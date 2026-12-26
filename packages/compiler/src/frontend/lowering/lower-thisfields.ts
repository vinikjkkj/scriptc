/**
 * TypeScript functions that declare their receiver (`function f(this: T, ..)`) and reach a class through a field
 * (`isInSubnet = common.isInSubnet`, `isCorrect = isCorrect4` with `const isCorrect4 = isCorrect(32)`): the body reads the
 * ambient receiver (dyn.this), so every call through such a field binds the instance, and the read is allowed only where
 * each reference in the program is one that binds it.
 */

import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import type { ClassInfo } from "./lower-classes.js";

const thisParamOf = (fn: ts.Node): boolean => {
  if (!ts.isFunctionExpression(fn) && !ts.isFunctionDeclaration(fn)) return false;
  const first = fn.parameters[0];
  return first !== undefined && ts.isIdentifier(first.name) && first.name.text === "this";
};

function symbolOf(L: Lowerer, node: ts.Node): ts.Symbol | undefined {
  const sym = L.resolveValueSymbol(node as ts.Identifier) ?? L.checker.getSymbolAtLocation(node);
  if (sym === undefined || sym === null) return undefined;
  return sym.flags & ts.SymbolFlags.Alias ? L.checker.getAliasedSymbol(sym) : sym;
}

/** The function `function f(..) { .. return function(this: T) {..}; }` hands out, when `callee` names such a factory. */
function factoryResult(L: Lowerer, callee: ts.Expression): ts.FunctionExpression | null {
  const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
  if (!ts.isIdentifier(name)) return null;
  const sym = symbolOf(L, name);
  const decl = sym === undefined ? undefined : L.checker.valueDeclarationOf(sym);
  if (decl === undefined || !ts.isFunctionDeclaration(decl) || decl.body === undefined) return null;
  for (const stmt of decl.body.statements) {
    if (ts.isReturnStatement(stmt) && stmt.expression !== undefined && ts.isFunctionExpression(stmt.expression) && thisParamOf(stmt.expression)) return stmt.expression;
  }
  return null;
}

/** True when the value of `expr` is a function that declares its receiver. */
function holdsThisFn(L: Lowerer, expr: ts.Expression, seen: Set<ts.Node>): boolean {
  if (seen.has(expr)) return false;
  seen.add(expr);
  if (ts.isFunctionExpression(expr)) return thisParamOf(expr);
  if (ts.isCallExpression(expr)) return factoryResult(L, expr.expression) !== null;
  const name = ts.isPropertyAccessExpression(expr) ? expr.name : expr;
  if (!ts.isIdentifier(name)) return false;
  const sym = symbolOf(L, name);
  const decl = sym === undefined ? undefined : L.checker.valueDeclarationOf(sym);
  if (decl === undefined) return false;
  if (ts.isFunctionDeclaration(decl)) return thisParamOf(decl);
  return ts.isVariableDeclaration(decl) && decl.initializer !== undefined && holdsThisFn(L, decl.initializer, seen);
}

/** True when a call `obj.name(..)` on an instance of `info` can reach a function that declares its receiver. */
export function fieldHoldsThisFn(L: Lowerer, info: ClassInfo, name: string): boolean {
  for (let c: ClassInfo | null = info; c; c = c.base) {
    const init = c.fieldOrder.find((f) => f.name === name)?.initializer;
    if (init !== undefined) return holdsThisFn(L, init, new Set());
  }
  return false;
}

const referencesMemo = new WeakMap<Lowerer, Map<string, ts.Identifier[]>>();

/** Every identifier of the program spelled `text`. */
function referencesOf(L: Lowerer, text: string): ts.Identifier[] {
  let byName = referencesMemo.get(L);
  if (byName === undefined) referencesMemo.set(L, (byName = new Map()));
  let found = byName.get(text);
  if (found === undefined) {
    const out: ts.Identifier[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isIdentifier(n) && n.text === text) out.push(n);
      ts.forEachChild(n, visit);
    };
    for (const sf of L.program.getSourceFiles()) if (!sf.isDeclarationFile && sf.text.includes(text)) visit(sf);
    byName.set(text, (found = out));
  }
  return found;
}

/** Every use of the binding `nameNode` hands the receiver over: `.call` / `.apply`, an argument, a class field initializer
 * (its calls bind the instance); for a factory, a call whose result is used that way. `arg` false refuses the argument form. */
function usesBind(L: Lowerer, nameNode: ts.Identifier, factory: boolean, seen: Set<ts.Symbol>, arg: boolean): boolean {
  const sym = symbolOf(L, nameNode);
  if (sym === undefined) return false;
  if (seen.has(sym)) return true;
  seen.add(sym);
  const valueBound = (use: ts.Node): boolean => {
    const parent = use.parent;
    if (parent === undefined) return false;
    if (ts.isPropertyDeclaration(parent) && parent.initializer === use) return true;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === use && (parent.name.text === "call" || parent.name.text === "apply")) {
      return parent.parent !== undefined && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
    }
    if (arg && ts.isCallExpression(parent) && parent.arguments.some((a) => a === use)) return true;
    return ts.isVariableDeclaration(parent) && parent.initializer === use && ts.isIdentifier(parent.name) && usesBind(L, parent.name, false, seen, arg);
  };
  return referencesOf(L, nameNode.text).every((ref) => {
    const parent = ref.parent;
    if (ref === nameNode || parent === undefined || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent)) return true;
    if (symbolOf(L, ref) !== sym) return true;
    const use: ts.Node = ts.isPropertyAccessExpression(parent) && parent.name === ref ? parent : ref;
    if (!factory) return valueBound(use);
    const call = use.parent;
    return call !== undefined && ts.isCallExpression(call) && call.expression === use && valueBound(call);
  });
}

/** Whether `this` inside `fn` (a function declaring its receiver) may be read from the ambient receiver. */
export function declaredThisIsBound(L: Lowerer, fn: ts.Node, arg = true): boolean {
  if (!thisParamOf(fn)) return false;
  if (ts.isFunctionDeclaration(fn)) return fn.name !== undefined && usesBind(L, fn.name, false, new Set(), arg);
  const parent = fn.parent;
  if (ts.isCallExpression(parent)) return true; // an inline callback
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return usesBind(L, parent.name, false, new Set(), arg);
  if (ts.isReturnStatement(parent)) {
    let outer: ts.Node | undefined = parent.parent;
    while (outer !== undefined && !ts.isFunctionLike(outer)) outer = outer.parent;
    return outer !== undefined && ts.isFunctionDeclaration(outer) && outer.name !== undefined && usesBind(L, outer.name, true, new Set(), arg);
  }
  return false;
}
