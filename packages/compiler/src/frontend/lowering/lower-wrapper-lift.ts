/* WRAPPER LOCALS FOR THE PROTOTYPE-CLASS ARM.
 *
 * A pre-class constructor declared inside a function (a bundler's module wrapper, an IIFE) becomes a class whose constructor, methods and statics
 * are module-level functions. Those bodies still read the wrapper's `var`s and functions, which a module-level function cannot capture.
 *
 * When the wrapper is PROVEN to run at most once, each of its bindings has exactly one instance for the whole program, so it can live in module
 * storage: every reference, inside the wrapper and inside the class bodies, resolves to one global. The order stays the wrapper's own: on entry
 * the `var`s become undefined and the function declarations are bound (JavaScript's hoisting), then the statements run as written.
 *
 * Everything else declines the class (it keeps the path it has without the arm): a wrapper that may run twice, a body reading a parameter of the
 * wrapper or a binding of another function, and a wrapper holding `let`, `const`, `class`, a destructuring declaration or a nested-block function
 * (their scope or temporal dead zone is not a module slot's). */
import * as ts from "../ts7/adapter.js";
import { DYN, type IrGlobal } from "../../ir/nodes.js";
import { bindingNeverReassigned } from "./lower-calls.js";
import type { Lowerer } from "./lowerer.js";
import { usableProtoClasses, type ProtoClass } from "./proto-class.js";

export interface LiftedWrapper {
  vars: ts.Identifier[];
  fns: ts.FunctionDeclaration[];
}

/** esbuild's `__commonJS`: the memo is stored before the callback runs, so each wrapped callback runs at most once. */
const COMMONJS_HELPER = /^\((\w+),(\w+)\)=>function\w*\(\)\{return\2\|\|\(0,\1\[(\w+)\(\1\)\[0\]\]\)\(\(\2=\{exports:\{\}\}\)\.exports,\2\),\2\.exports\}$/;

function enclosingFunctionOf(n: ts.Node): ts.FunctionLikeDeclaration | undefined {
  for (let p: ts.Node | undefined = n.parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
    if (ts.isFunctionLike(p)) return p as ts.FunctionLikeDeclaration;
  }
  return undefined;
}

/** Evaluated once per program: no function and no loop above it. */
function atTopLevel(n: ts.Node): boolean {
  for (let p: ts.Node | undefined = n.parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
    if (ts.isFunctionLike(p) || ts.isForStatement(p) || ts.isForInStatement(p) || ts.isForOfStatement(p) || ts.isWhileStatement(p) || ts.isDoStatement(p)) return false;
  }
  return true;
}

function unparen(e: ts.Node): ts.Node {
  while (e.parent !== undefined && ts.isParenthesizedExpression(e.parent)) e = e.parent;
  return e;
}

/** The variable a name reads, when nothing ever writes it, with its initializer. */
function fixedVar(L: Lowerer, name: ts.Identifier): ts.Expression | null {
  const symbol = L.checker.getSymbolAtLocation(name);
  const decl = symbol ? L.checker.valueDeclarationOf(symbol) : undefined;
  if (!symbol || !decl || !ts.isVariableDeclaration(decl) || decl.initializer === undefined || !bindingNeverReassigned(L, symbol, decl)) return null;
  return decl.initializer;
}

function isCommonJsHelperCallee(L: Lowerer, callee: ts.Expression): boolean {
  if (!ts.isIdentifier(callee)) return false;
  const helper = fixedVar(L, callee);
  if (helper === null || !ts.isArrowFunction(helper)) return false;
  const sf = helper.getSourceFile();
  const m = COMMONJS_HELPER.exec(sf.text.slice(helper.getStart(sf), helper.end).replace(/\s+/g, ""));
  if (m === null) return false;
  // The key lookup must be Object.getOwnPropertyNames: another function could keep the callback and call it again.
  let lookup: ts.Identifier | null = null;
  ts.walkPreorder(helper, (n) => {
    if (lookup === null && ts.isIdentifier(n) && n.text === m[3] && ts.isCallExpression(n.parent) && n.parent.expression === n) lookup = n;
    return undefined;
  });
  const init = lookup === null ? null : fixedVar(L, lookup);
  return init !== null && ts.isPropertyAccessExpression(init) && init.name.text === "getOwnPropertyNames" &&
    ts.isIdentifier(init.expression) && init.expression.text === "Object";
}

function runsAtMostOnce(L: Lowerer, w: ts.FunctionLikeDeclaration): boolean {
  if (ts.isFunctionExpression(w) || ts.isArrowFunction(w)) {
    const value = unparen(w);
    const p = value.parent;
    // An IIFE. A named function expression could call itself again.
    if (ts.isCallExpression(p) && p.expression === value) return (ts.isArrowFunction(w) || w.name === undefined) && atTopLevel(p);
  }
  let literal: ts.Node | undefined;
  if (ts.isMethodDeclaration(w)) literal = w.parent;
  else if ((ts.isFunctionExpression(w) || ts.isArrowFunction(w)) && ts.isPropertyAssignment(unparen(w).parent)) literal = unparen(w).parent.parent;
  if (literal === undefined || !ts.isObjectLiteralExpression(literal) || literal.properties.length !== 1) return false;
  const call = literal.parent;
  return ts.isCallExpression(call) && call.arguments.length === 1 && call.arguments[0] === literal && atTopLevel(call) && isCommonJsHelperCallee(L, call.expression);
}

/** The wrapper's own bindings, or null when one of them cannot be a module slot. */
function bindingsOf(w: ts.FunctionLikeDeclaration): LiftedWrapper | null {
  const body = w.body;
  if (body === undefined || !ts.isBlock(body)) return null;
  const out: LiftedWrapper = { vars: [], fns: [] };
  let liftable = true;
  ts.walkPreorder(body, (n) => {
    if (!liftable) return "stop";
    if (ts.isFunctionDeclaration(n)) {
      if (n.parent !== body || n.name === undefined || n.body === undefined) liftable = false;
      else out.fns.push(n);
      return "skip";
    }
    if (ts.isFunctionLike(n)) return "skip";
    if (ts.isClassDeclaration(n)) liftable = false;
    if (ts.isVariableDeclarationList(n) && (ts.getCombinedNodeFlags(n) & ts.NodeFlags.BlockScoped) !== 0) liftable = false;
    if (ts.isVariableDeclaration(n) && !ts.isCatchClause(n.parent)) {
      if (ts.isIdentifier(n.name)) out.vars.push(n.name);
      else liftable = false;
    }
    return undefined;
  });
  return liftable ? out : null;
}

/** What a class body reads from around itself: "none" (module bindings and its own), "wrapper" (the wrapper's vars and functions), or "other". */
function reads(L: Lowerer, body: ts.Node, wrapper: ts.FunctionLikeDeclaration): "none" | "wrapper" | "other" {
  let answer: "none" | "wrapper" | "other" = "none";
  const sf = wrapper.getSourceFile();
  ts.walkPreorder(body, (n) => {
    if (answer === "other") return "stop";
    if (!ts.isIdentifier(n)) return undefined;
    const p = n.parent;
    if ((ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p)) && p.name === n) return undefined;
    const symbol = ts.isShorthandPropertyAssignment(p) ? L.checker.getShorthandAssignmentValueSymbol(p) : L.checker.getSymbolAtLocation(n);
    const decl = symbol ? L.checker.valueDeclarationOf(symbol) : undefined;
    if (decl === undefined || decl.getSourceFile() !== sf) return undefined;
    const owner = enclosingFunctionOf(decl);
    if (owner === undefined || (owner.pos >= body.pos && owner.end <= body.end)) return undefined;
    const slot = ts.isFunctionDeclaration(decl) || (ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) && !ts.isCatchClause(decl.parent));
    answer = owner === wrapper && slot ? "wrapper" : "other";
    return undefined;
  });
  return answer;
}

/** Run once per file, before any collection: gives module storage to the locals of each once-run wrapper whose classes read them, and takes
 * the classes that cannot be served that way off the arm (a null entry in protoClassByCtor is the arm's standing refusal). */
export function liftProtoWrapperLocals(L: Lowerer, sf: ts.SourceFile): void {
  const byWrapper = new Map<ts.FunctionLikeDeclaration, ProtoClass[]>();
  for (const c of usableProtoClasses(sf)) {
    if (c.mergedMethods.length > 0 || ts.isSourceFile(c.scope)) continue;
    const w = c.scope as ts.FunctionLikeDeclaration;
    const list = byWrapper.get(w);
    if (list === undefined) byWrapper.set(w, [c]);
    else list.push(c);
  }
  for (const [w, classes] of byWrapper) {
    const needing: ProtoClass[] = [];
    const refused: ProtoClass[] = [];
    for (const c of classes) {
      const bodies: ts.Node[] = [c.ctor, ...c.methods.map((m) => m.fn), ...c.staticFns.map((s) => s.fn)];
      const found = bodies.map((b) => reads(L, b, w));
      if (found.includes("other")) refused.push(c);
      else if (found.includes("wrapper")) needing.push(c);
    }
    const bindings = needing.length === 0 ? null : runsAtMostOnce(L, w) ? bindingsOf(w) : null;
    if (bindings === null) refused.push(...needing);
    for (const c of refused) L.protoClassByCtor.set(c.ctor, null);
    const body = w.body;
    if (bindings === null || body === undefined) continue;
    // A constructor that became a class is a class, not a slot.
    const classes_ = new Set<ts.Node>(classes.filter((c) => !refused.includes(c)).map((c) => c.ctor));
    const lifted: LiftedWrapper = { vars: [], fns: [] };
    const give = (name: ts.Identifier): boolean => {
      const symbol = L.checker.getSymbolAtLocation(name);
      if (!symbol || L.globalsBySymbol.has(symbol)) return false;
      const g: IrGlobal = { id: `%g.${L.qualify(sf, `wl${w.pos}.${name.text}`)}`, name: name.text, type: DYN, mutable: true };
      L.globalsBySymbol.set(symbol, g);
      L.globalsList.push(g);
      return true;
    };
    for (const fn of bindings.fns) {
      if (classes_.has(fn) || !give(fn.name!)) continue;
      lifted.fns.push(fn);
      L.liftedFnDecls.add(fn);
    }
    for (const name of bindings.vars) {
      const init = (name.parent as ts.VariableDeclaration).initializer;
      if (init !== undefined && classes_.has(init)) continue;
      if (give(name)) lifted.vars.push(name);
    }
    L.liftedWrapperBodies.set(body, lifted);
  }
}
