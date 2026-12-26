/** Node's Agent compiled as program code (ambient/node-http-agent.ts, a port of 24.15's). It joins the program only when a
 * class extends http.Agent / https.Agent or one is constructed with options; those agents pool and reuse sockets by Node's
 * own rules. A bare `new http.Agent()` stays the runtime's. */
import { createRequire } from "node:module";
import * as ts from "./ts7/adapter.js";
import { tsgoPath } from "./shared.js";
import type { ClassInfo } from "./lowering/lower-classes.js";
import type { Lowerer } from "./lowering/lowerer.js";

const require = createRequire(import.meta.url);
let cachedPath: string | null = null;

export function agentPortPath(): string {
  return (cachedPath ??= tsgoPath(require.resolve("@scriptc/compiler/node-http-agent.ts")));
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
  const port = L.program.getSourceFile(agentPortPath());
  const decl = port?.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === name);
  const symbol = decl?.name ? L.checker.getSymbolAtLocation(decl.name) : undefined;
  return symbol ? L.classBySymbol.get(symbol) : undefined;
}

/** The IR name of one of the port's exported functions. */
export function agentPortFunction(L: Lowerer, name: string): string | null {
  const port = L.program.getSourceFile(agentPortPath());
  const decl = port?.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name);
  const symbol = decl?.name ? L.checker.getSymbolAtLocation(decl.name) : undefined;
  const sig = symbol ? L.fnSigsBySymbol.get(symbol) : undefined;
  if (sig === undefined) return null;
  L.noteEdge(sig.name);
  return sig.name;
}

export function programNeedsAgentPort(program: ts.Program): boolean {
  let checker: ts.TypeChecker | null = null;
  let found = false;
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || !sf.text.includes("Agent") || !(sf.text.includes("extends") || sf.text.includes("new "))) continue;
    ts.walkPreorder(sf, (n) => {
      if (found) return undefined;
      if (ts.isHeritageClause(n) && n.token === ts.SyntaxKind.ExtendsKeyword && n.types.length === 1) {
        checker ??= program.getTypeChecker();
        if (nodeAgentHeritage(checker, n.types[0]!.expression) !== null) found = true;
      } else if (ts.isNewExpression(n) && (n.arguments?.length ?? 0) > 0) {
        checker ??= program.getTypeChecker();
        if (nodeAgentHeritage(checker, n.expression) !== null) found = true;
      }
      return undefined;
    });
    if (found) return true;
  }
  return false;
}
