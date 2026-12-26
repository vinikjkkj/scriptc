/* THE OVERRIDE PIN. An override may narrow the parameters of an untyped base method (`createSocket(req: ClientRequest,
 * options: AgentConnectOpts, cb: …)` over Agent's `any` ones): legal TypeScript, and erased at run time. The vtable slot
 * passes the base's checked-dynamic values, and converting them to the narrower shapes at the border would copy them, so a
 * write the override makes (agents mutate their options) would never reach the caller. Such a parameter is therefore
 * re-served as `any`: the same JavaScript, the same object. Same second load as the retype pin. */
import * as ts from "./ts7/adapter.js";
import { agentPortPaths, isAgentPortFile, nodeAgentHeritage } from "./node-agent-port.js";
import type { RetypePin } from "./retype-pin.js";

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

  const visit = (sf: ts.SourceFile, node: ts.Node): void => {
    if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.heritageClauses !== undefined) {
      for (const member of node.members) {
        if (!ts.isMethodDeclaration(member) || member.body === undefined || !ts.isIdentifier(member.name)) continue;
        if (ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) continue;
        member.parameters.forEach((p, i) => {
          if (p.type === undefined || untyped(p) || p.dotDotDotToken !== undefined) return;
          if (p.type.kind === ts.SyntaxKind.UnknownKeyword) return;
          if (ts.isIdentifier(p.name) && p.name.text === "this") return;
          if (!inheritsUntyped(node, (member.name as ts.Identifier).text, i, new Set())) return;
          const start = p.type.getStart(sf);
          const end = p.type.getEnd();
          const list = pins.get(sf.fileName) ?? [];
          list.push({ start, end, text: sf.text.slice(start, end), why: "override of an untyped parameter", replacement: "any" });
          pins.set(sf.fileName, list);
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
