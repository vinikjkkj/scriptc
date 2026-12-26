/* THE OVERRIDE PIN. An override may narrow the parameters of an untyped base method (`createSocket(req: ClientRequest,
 * options: AgentConnectOpts, cb: …)` over Agent's `any` ones): legal TypeScript, and erased at run time. The vtable slot
 * passes the base's checked-dynamic values, and converting them to the narrower shapes at the border would copy them, so a
 * write the override makes (agents mutate their options) would never reach the caller. Such a parameter is therefore
 * re-served as `any`: the same JavaScript, the same object. Same second load as the retype pin.
 *
 * The same holds inside a class on the Agent port for a parameter typed by an interface built on Node's connect options
 * (agent-base's `AgentConnectOpts`, which adds `secureEndpoint`), and for a constructor parameter built on them or on
 * AgentOptions (socks-proxy-agent's `SocksProxyAgentOptions`): the value is the port's own untyped options object.
 * Such a type elsewhere (ioredis' RedisOptions) stays the package's record. */
import * as ts from "./ts7/adapter.js";
import { agentPortPaths, isAgentPortFile, nodeAgentHeritage } from "./node-agent-port.js";
import type { RetypePin } from "./retype-pin.js";
import { isDeclaredInAmbientModule, NODE_CONNECT_OPTION_INTERFACES } from "./types.js";

const untyped = (p: ts.ParameterDeclaration): boolean => p.type === undefined || p.type.kind === ts.SyntaxKind.AnyKeyword;

export function computeOverridePins(program: ts.Program): Map<string, RetypePin[]> {
  const pins = new Map<string, RetypePin[]>();
  let checker: ts.TypeChecker | null = null;

  const baseOf = (cls: ts.ClassLikeDeclaration): ts.ClassLikeDeclaration | null => {
    const expr = cls.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
    if (expr === undefined) return null;
    checker ??= program.getTypeChecker();
    const agent = nodeAgentHeritage(checker, expr);
    if (agent !== null) {
      const port = program.getSourceFile(agentPortPaths()[agent === "https" ? 1 : 0]);
      const name = agent === "https" ? "HttpsAgent" : "Agent";
      return port?.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === name) ?? null;
    }
    let symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(expr) ? expr.name : expr);
    if (symbol === undefined) return null;
    if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const decl = checker.declarationsOf(symbol).find(ts.isClassDeclaration);
    return decl === undefined || decl.getSourceFile().isDeclarationFile ? null : decl;
  };

  /* Whether parameter `i` of the method `name` inherited by `cls` is a checked-dynamic slot: untyped where it is declared,
   * or itself an override this pin re-serves. */
  const inheritsUntyped = (cls: ts.ClassLikeDeclaration, name: string, i: number, seen: Set<ts.ClassLikeDeclaration>): boolean => {
    const base = baseOf(cls);
    if (base === null || seen.has(base)) return false;
    seen.add(base);
    const method = base.members.find(
      (m): m is ts.MethodDeclaration => ts.isMethodDeclaration(m) && m.body !== undefined && ts.isIdentifier(m.name) && m.name.text === name,
    );
    if (method === undefined) return inheritsUntyped(base, name, i, seen);
    const p = method.parameters[i];
    if (p === undefined) return false;
    return untyped(p) || inheritsUntyped(base, name, i, seen);
  };

  const onAgentPort = (cls: ts.ClassLikeDeclaration, seen: Set<ts.ClassLikeDeclaration>): boolean => {
    const base = baseOf(cls);
    if (base === null || seen.has(base)) return false;
    seen.add(base);
    return isAgentPortFile(base.getSourceFile().fileName) || onAgentPort(base, seen);
  };

  /* An interface (or a union or intersection holding one) that is, or extends, one of Node's connect-option interfaces. */
  const builtOnConnectOptions = (t: ts.Type, seen: Set<ts.Type>): boolean => {
    if (seen.has(t)) return false;
    seen.add(t);
    if (t.isUnionType() || t.flags & ts.TypeFlags.Intersection) return ts.constituentTypes(t).some((p) => builtOnConnectOptions(p, seen));
    const symbol = t.getSymbol();
    if (symbol === undefined) return false;
    checker ??= program.getTypeChecker();
    const module = NODE_CONNECT_OPTION_INTERFACES.get(symbol.name) ?? (symbol.name === "AgentOptions" ? "http" : undefined);
    return checker.declarationsOf(symbol).filter(ts.isInterfaceDeclaration).some((d) =>
      (module !== undefined && d.getSourceFile().isDeclarationFile && isDeclaredInAmbientModule(d, module)) ||
      (d.heritageClauses ?? []).some((clause) => clause.types.some((base) => builtOnConnectOptions(checker!.getTypeAtLocation(base), seen))));
  };

  /* Whether the accessor `name` inherited by `cls` is declared over `any` (Agent's `defaultPort` and `protocol`), or is
   * itself an override this pin re-serves. */
  const inheritsUntypedAccessor = (cls: ts.ClassLikeDeclaration, name: string, seen: Set<ts.ClassLikeDeclaration>): boolean => {
    const base = baseOf(cls);
    if (base === null || seen.has(base)) return false;
    seen.add(base);
    const get = base.members.find(
      (m): m is ts.GetAccessorDeclaration => ts.isGetAccessor(m) && ts.isIdentifier(m.name) && m.name.text === name,
    );
    if (get?.type?.kind === ts.SyntaxKind.AnyKeyword) return true;
    return inheritsUntypedAccessor(base, name, seen);
  };

  /* A primitive annotation: the getter's value crosses into the dynamic slot with nothing to copy. */
  const primitive = (t: ts.TypeNode): boolean =>
    t.kind === ts.SyntaxKind.NumberKeyword || t.kind === ts.SyntaxKind.StringKeyword || t.kind === ts.SyntaxKind.BooleanKeyword;

  const visit = (sf: ts.SourceFile, node: ts.Node): void => {
    if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.heritageClauses !== undefined) {
      let port: boolean | null = null;
      const pin = (type: ts.TypeNode): void => {
        const start = type.getStart(sf);
        const end = type.getEnd();
        const list = pins.get(sf.fileName) ?? [];
        list.push({ start, end, text: sf.text.slice(start, end), why: "parameter of an untyped value", replacement: "any" });
        pins.set(sf.fileName, list);
      };
      for (const member of node.members) {
        if ((ts.isGetAccessor(member) || ts.isSetAccessor(member)) && ts.isIdentifier(member.name)) {
          const type = ts.isGetAccessor(member) ? member.type : member.parameters[0]?.type;
          if (type !== undefined && primitive(type) && inheritsUntypedAccessor(node, member.name.text, new Set())) pin(type);
          continue;
        }
        if (ts.isConstructorDeclaration(member)) {
          for (const p of member.parameters) {
            // a parameter property declares a field of the written type: left as written
            if (p.type === undefined || untyped(p) || p.dotDotDotToken !== undefined || ts.getModifiers(p)?.length) continue;
            port ??= onAgentPort(node, new Set());
            checker ??= program.getTypeChecker();
            if (port && builtOnConnectOptions(checker.getTypeAtLocation(p.type), new Set())) pin(p.type);
          }
          continue;
        }
        if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name)) continue;
        if (ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) continue;
        const name = member.name.text;
        member.parameters.forEach((p, i) => {
          if (p.type === undefined || untyped(p) || p.dotDotDotToken !== undefined) return;
          if (p.type.kind === ts.SyntaxKind.UnknownKeyword) return;
          if (ts.isIdentifier(p.name) && p.name.text === "this") return;
          port ??= onAgentPort(node, new Set());
          checker ??= program.getTypeChecker();
          if (!(port && builtOnConnectOptions(checker.getTypeAtLocation(p.type), new Set())) &&
              !(member.body !== undefined && inheritsUntyped(node, name, i, new Set()))) return;
          pin(p.type);
        });
      }
    }
    node.forEachChild((child) => visit(sf, child));
  };
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || isAgentPortFile(sf.fileName) || !sf.text.includes("extends")) continue;
    visit(sf, sf);
  }
  return pins;
}
