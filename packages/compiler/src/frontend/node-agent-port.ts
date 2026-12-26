/** Node's Agent compiled as program code (ambient/node-http-agent.ts, a port of 24.15's). It joins the program only when a
 * class extends http.Agent / https.Agent, one is constructed with options, or one is held as a value; those agents pool and
 * reuse sockets by Node's own rules. A bare `new http.Agent()` that only ever serves as a request's `agent` option stays
 * the runtime's: nothing but the request can see it, so it has no members to answer for. */
import { createRequire } from "node:module";
import * as ts from "./ts7/adapter.js";
import { tsgoPath } from "./shared.js";
import type { ClassInfo } from "./lowering/lower-classes.js";
import type { Lowerer } from "./lowering/lowerer.js";
import type { FnSig } from "./lowering/lower-calls.js";

const require = createRequire(import.meta.url);
let cachedPaths: readonly [string, string, string] | null = null;

/** The port's files: http.Agent's, https.Agent's (which imports it), and events.once's. */
export function agentPortPaths(): readonly [string, string, string] {
  return (cachedPaths ??= [
    tsgoPath(require.resolve("@scriptc/compiler/node-http-agent.ts")),
    tsgoPath(require.resolve("@scriptc/compiler/node-https-agent.ts")),
    tsgoPath(require.resolve("@scriptc/compiler/node-events-once.ts")),
  ]);
}

export function isAgentPortFile(fileName: string): boolean {
  return agentPortPaths().includes(fileName);
}

/** Which builtin Agent a symbol names ("http" / "https"), or null. */
export function nodeAgentModuleOf(checker: ts.TypeChecker, symbol: ts.Symbol | null | undefined): "http" | "https" | null {
  if (!symbol) return null;
  const sym = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  if (sym.name !== "Agent") return null;
  for (const d of checker.declarationsOf(sym)) {
    if (!d.getSourceFile().isDeclarationFile) continue;
    for (let node: ts.Node | undefined = d.parent; node; node = node.parent) {
      if (!ts.isModuleDeclaration(node) || !ts.isStringLiteral(node.name)) continue;
      const name = node.name.text.replace(/^node:/, "");
      if (name === "http" || name === "https") return name;
    }
  }
  return null;
}

/** The builtin Agent an `extends` expression names, or null. */
export function nodeAgentHeritage(checker: ts.TypeChecker, expr: ts.Expression): "http" | "https" | null {
  const name = ts.isPropertyAccessExpression(expr) ? expr.name : ts.isIdentifier(expr) ? expr : null;
  return name === null ? null : nodeAgentModuleOf(checker, checker.getSymbolAtLocation(name));
}

/** The port's class in this program, or undefined when no class extends a builtin Agent. */
export function agentPortInfo(L: Lowerer, name: "Agent" | "HttpsAgent"): ClassInfo | undefined {
  const port = L.program.getSourceFile(agentPortPaths()[name === "HttpsAgent" ? 1 : 0]);
  const decl = port?.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === name);
  const symbol = decl?.name ? L.checker.getSymbolAtLocation(decl.name) : undefined;
  return symbol ? L.classBySymbol.get(symbol) : undefined;
}

/** An events.once port function's signature. */
export function eventsOnceSig(L: Lowerer, fn: string): FnSig | null {
  const port = L.program.getSourceFile(agentPortPaths()[2]);
  const decl = port?.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === fn);
  const symbol = decl?.name ? L.checker.getSymbolAtLocation(decl.name) : undefined;
  const sig = symbol ? L.fnSigsBySymbol.get(symbol) : undefined;
  if (sig !== undefined) L.noteEdge(sig.name);
  return sig ?? null;
}

/** The IR name of one of the port's exported functions. */
export function agentPortFunction(L: Lowerer, name: string): string | null {
  const file = name === "scIsHttpsAgent" || name === "scHttpsAgentName" ? 1 : 0;
  const port = L.program.getSourceFile(agentPortPaths()[file]);
  const decl = port?.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name);
  const symbol = decl?.name ? L.checker.getSymbolAtLocation(decl.name) : undefined;
  const sig = symbol ? L.fnSigsBySymbol.get(symbol) : undefined;
  if (sig === undefined) return null;
  L.noteEdge(sig.name);
  return sig.name;
}

/** Options the runtime's own agent carries out exactly: no options, or a literal that cannot turn keepAlive on. Such a
 * program compiles as it did before the port existed. */
export function nativeAgentOptions(args: ts.NodeArray<ts.Expression> | undefined): boolean {
  const options = args?.[0];
  if (options === undefined) return true;
  if (args!.length !== 1 || !ts.isObjectLiteralExpression(options)) return false;
  return options.properties.every((p) => {
    if (!(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))) return false;
    if (!(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) return false;
    if (p.name.text === "keepAlive") return ts.isPropertyAssignment(p) && p.initializer.kind === ts.SyntaxKind.FalseKeyword;
    return NATIVE_AGENT_KEYS.has(p.name.text);
  });
}

/** The expression an outer node sees: itself, past parentheses, casts and `!`. */
function outermost(n: ts.Node): ts.Node {
  let e = n;
  while (e.parent && (ts.isParenthesizedExpression(e.parent) || ts.isAsExpression(e.parent) || ts.isSatisfiesExpression(e.parent) || ts.isNonNullExpression(e.parent))) {
    e = e.parent;
  }
  return e;
}

/** `{ agent: value }` (or `{ agent }`) written straight into a `request(...)` / `get(...)` call. */
function isRequestAgentOption(value: ts.Node): boolean {
  const e = outermost(value);
  const property = e.parent;
  if (!property) return false;
  const named = (ts.isPropertyAssignment(property) && property.initializer === e) || ts.isShorthandPropertyAssignment(property);
  if (!named || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) || property.name.text !== "agent") return false;
  const literal = outermost(property.parent);
  const call = literal.parent;
  if (!call || !ts.isCallExpression(call) || !call.arguments.includes(literal as ts.Expression)) return false;
  const callee = call.expression;
  const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
  return name === "request" || name === "get";
}

/** An agent the runtime's own may stand for: options it carries out exactly, and no use but serving requests (given
 * straight to one, or held in a `const` whose every mention is such an option or its `destroy()`). */
export function nativeAgentNew(checker: ts.TypeChecker, expr: ts.NewExpression): boolean {
  if (!nativeAgentOptions(expr.arguments)) return false;
  if (isRequestAgentOption(expr)) return true;
  const e = outermost(expr);
  const declaration = e.parent;
  if (!declaration || !ts.isVariableDeclaration(declaration) || declaration.initializer !== e || !ts.isIdentifier(declaration.name)) return false;
  const list = declaration.parent;
  if (!ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.Const) === 0) return false;
  const statement = list.parent;
  if (ts.isVariableStatement(statement) && statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return false;
  const symbol = checker.getSymbolAtLocation(declaration.name);
  if (!symbol) return false;
  const name = declaration.name.text;
  let only = true;
  ts.walkPreorder(expr.getSourceFile(), (n) => {
    if (!only || !ts.isIdentifier(n) || n === declaration.name || n.text !== name) return undefined;
    const shorthand = ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n;
    const mentioned = shorthand ? checker.getShorthandAssignmentValueSymbol(n.parent) : checker.getSymbolAtLocation(n);
    if (mentioned !== symbol) return undefined;
    const use = outermost(n);
    const member = use.parent;
    const destroyed = member && ts.isPropertyAccessExpression(member) && member.expression === use && member.name.text === "destroy" &&
      ts.isCallExpression(member.parent) && member.parent.expression === member;
    if (!destroyed && !isRequestAgentOption(n)) only = false;
    return undefined;
  });
  return only;
}

const NATIVE_AGENT_KEYS = new Set(["keepAliveMsecs", "maxSockets", "maxFreeSockets", "timeout", "port", "scheduling"]);

/** The `X` of an `X.prototype.getName` read, else null. */
export function agentProtoGetName(n: ts.Node): ts.Expression | null {
  if (!ts.isPropertyAccessExpression(n) || n.name.text !== "getName") return null;
  const proto = n.expression;
  return ts.isPropertyAccessExpression(proto) && proto.name.text === "prototype" ? proto.expression : null;
}

/** Whether a source may call events.once: an import or require of "events" and the word. Over-including only compiles
 * a function nothing reaches. */
function callsEventsOnce(sf: ts.SourceFile): boolean {
  return /["'](?:node:)?events["']/.test(sf.text) && /\bonce\b/.test(sf.text);
}

/** The port files this program needs: http.Agent's and https.Agent's (one is extended or built with options), and
 * events.once's. */
export function agentPortRoots(program: ts.Program): string[] {
  let checker: ts.TypeChecker | null = null;
  let http = false;
  let https = false;
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || !sf.text.includes("Agent") || !(sf.text.includes("extends") || sf.text.includes("new ") || sf.text.includes(".prototype.getName"))) continue;
    ts.walkPreorder(sf, (n) => {
      if (https) return undefined;
      let used: ts.Expression | null = null;
      if (ts.isHeritageClause(n) && n.token === ts.SyntaxKind.ExtendsKeyword && n.types.length === 1) used = n.types[0]!.expression;
      else if (ts.isNewExpression(n) && nodeAgentHeritage((checker ??= program.getTypeChecker()), n.expression) !== null && !nativeAgentNew(checker, n)) used = n.expression;
      else used = agentProtoGetName(n);
      if (used === null) return undefined;
      checker ??= program.getTypeChecker();
      const module = nodeAgentHeritage(checker, used);
      if (module !== null) http = true;
      if (module === "https") https = true;
      return undefined;
    });
    if (https) break;
  }
  const once = program.getSourceFiles().some((sf) => !sf.isDeclarationFile && callsEventsOnce(sf));
  return [...agentPortPaths().slice(0, https ? 2 : http ? 1 : 0), ...(once ? [agentPortPaths()[2]] : [])];
}
