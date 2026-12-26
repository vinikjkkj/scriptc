/* JSDoc scalar and EventEmitter parameter claims in JavaScript sources.
 *
 * Node never enforces JSDoc. A `@param {string}` on a JS function declaration is the checker's type for the parameter, and an IR slot typed from it
 * would make the compiled program throw or trap where Node runs (an `undefined` arrives, a number arrives). The claim may only be an optimisation that
 * is PROVEN safe over the whole program:
 *  - "keep": the function does not escape as a value and every direct call passes an argument whose static type conforms to the claim;
 *  - "undef": the only extra that can arrive is undefined (an omitted argument, a `T | undefined` argument), or the function escapes as a value
 *    (a callee through a dyn box, a record or expando slot, an export), whose callers are open-world: the claim plus the undefined JS callers omit;
 *  - "dyn": a type other than the claim arrives at a function that does not escape.
 * A claim of Node's emitter classes (`{EventEmitter}`, `{Duplex}`, ...) is planned too: a call that passes a value the claimed class does not represent
 * (a `http.Server`, a `net.Socket`, an untyped value) makes the slot "dyn", which keeps the value itself.
 * The plans are computed once per program, before any type is mapped, because a function VALUE's type (a slot the function is stored in) spells the same
 * parameter types as the function itself.
 */
import * as ts from "./ts7/adapter.js";
import { isJsSourceFile } from "./program.js";

export type JsDocParamPlan = "keep" | "undef" | "dyn";

/** Parameters whose representation is not the claim's: "undef" or "dyn". Absent = "keep". */
export const JSDOC_PARAM_PLANS = new WeakMap<ts.Node, "undef" | "dyn">();
/** Parameters whose emitter claim is not proven: the checker's type for them answers no question, so every read is typed `any` (Lowerer.typeOf). */
export const JSDOC_UNTYPED_EMITTERS = new WeakSet<ts.Node>();
/** Their names, per program, so a read of any other name costs one set test. */
export const JSDOC_UNTYPED_NAMES = new WeakMap<ts.Program, Set<string>>();
/** Function declarations whose value escapes (any reference other than a direct call, or an export). */
export const JSDOC_ESCAPING_FNS = new WeakSet<ts.Node>();
/** JS function declarations whose JSDoc scalar RETURN claim the body contradicts (a bare `return;`, a returned value whose own type admits undefined,
 * or the pass-through of another such function's result): their result is the scalar OR undefined, in the function and in every function VALUE built
 * from it. */
export const JSDOC_WIDENED_RETURNS = new WeakSet<ts.Node>();
const computed = new WeakSet<ts.Program>();

type Claim = "number" | "string" | "boolean" | { emitter: string };

/** Defaulted parameters of JavaScript function declarations that some caller, or an unseen one, can give another kind of value. */
export const UNPROVEN_DEFAULTS = new WeakSet<ts.ParameterDeclaration>();

/** The scalar a parameter's DEFAULT types it as (`(a = 1)`): in a JavaScript file that is inference, not a promise any caller made. */
export function defaultClaimOf(checker: ts.TypeChecker, p: ts.ParameterDeclaration): "number" | "string" | "boolean" | null {
  if (!ts.isIdentifier(p.name) || p.initializer === undefined || p.dotDotDotToken) return null;
  const t = checker.getTypeAtLocation(p.name);
  if ((t.flags & ts.TypeFlags.BooleanLike) !== 0) return "boolean";
  if (t.isUnionType()) return null;
  if ((t.flags & ts.TypeFlags.StringLike) !== 0) return "string";
  return (t.flags & ts.TypeFlags.NumberLike) !== 0 ? "number" : null;
}

function claimOf(checker: ts.TypeChecker, p: ts.ParameterDeclaration): Claim | null {
  if (!ts.isIdentifier(p.name) || p.dotDotDotToken || p.questionToken || p.name.text === "this") return null;
  if (p.initializer) return defaultClaimOf(checker, p);
  const t = checker.getTypeAtLocation(p.name);
  if (t.isUnionType()) return null;
  if ((t.flags & ts.TypeFlags.StringLike) !== 0) return "string";
  if ((t.flags & ts.TypeFlags.NumberLike) !== 0) return "number";
  if ((t.flags & ts.TypeFlags.BooleanLike) !== 0) return "boolean";
  const emitter = nodeEmitterName(checker, t);
  return emitter === null ? null : { emitter };
}

/** Node's emitter classes a program's JSDoc names, each with the ones the runtime represents it by (itself and its subclasses). A `net.Socket` or an
 * `http.Server` is an EventEmitter and a stream to the checker, but not one of these representations. */
const EMITTER_FAMILY = new Map<string, readonly string[]>([
  ["EventEmitter", ["EventEmitter", "Stream", "Readable", "Writable", "Duplex", "Transform", "PassThrough"]],
  ["Stream", ["Stream", "Readable", "Writable", "Duplex", "Transform", "PassThrough"]],
  ["Readable", ["Readable", "Duplex", "Transform", "PassThrough"]],
  ["Writable", ["Writable", "Duplex", "Transform", "PassThrough"]],
  ["Duplex", ["Duplex", "Transform", "PassThrough"]],
  ["Transform", ["Transform", "PassThrough"]],
  ["PassThrough", ["PassThrough"]],
]);

/** The name of the Node emitter class `t` is, as the typings declare it, or null. */
function nodeEmitterName(checker: ts.TypeChecker, t: ts.Type): string | null {
  const sym = t.getSymbol();
  if (sym === undefined || !EMITTER_FAMILY.has(sym.name)) return null;
  return checker.declarationsOf(sym).some((d) => d.getSourceFile().isDeclarationFile) ? sym.name : null;
}

/** A value the runtime represents as the claimed emitter class: an instance of one of its representations, or of a class of the program that
 * extends one. */
function isRepresentedEmitter(checker: ts.TypeChecker, t: ts.Type, claim: string): boolean {
  if (t.isUnionType()) return false;
  const name = nodeEmitterName(checker, t);
  if (name !== null) return EMITTER_FAMILY.get(claim)!.includes(name);
  const sym = t.getSymbol();
  if (sym === undefined) return false;
  return checker.declarationsOf(sym).some((d) => {
    if (!(ts.isClassDeclaration(d) || ts.isClassExpression(d)) || d.getSourceFile().isDeclarationFile) return false;
    const base = d.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
    return base !== undefined && isRepresentedEmitter(checker, checker.getTypeAtLocation(base), claim);
  });
}

/** How the argument type `t` meets the scalar claim: "ok", "undef" (undefined is the only extra) or "other". */
function meets(checker: ts.TypeChecker, t: ts.Type, claim: Claim): "ok" | "undef" | "other" {
  if (typeof claim === "object") return isRepresentedEmitter(checker, t, claim.emitter) ? "ok" : "other";
  const wanted = claim === "number" ? ts.TypeFlags.NumberLike : claim === "string" ? ts.TypeFlags.StringLike : ts.TypeFlags.BooleanLike;
  const parts = t.isUnionType() ? ts.constituentTypes(t) : [t];
  let undef = false;
  for (const part of parts) {
    if ((part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0) {
      undef = true;
      continue;
    }
    if ((part.flags & wanted) === 0) return "other";
  }
  return undef ? "undef" : "ok";
}

/** A parameter claimed to be primitives or arrays of them, which the body nevertheless tests for being another object. */
export function bodyAcceptsOtherObjects(checker: ts.TypeChecker, p: ts.ParameterDeclaration, body: ts.Node): boolean {
  const name = (p.name as ts.Identifier).text;
  const t = checker.getTypeAtLocation(p.name);
  if (!t.isUnionType()) return false;
  const plain = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null;
  if (!ts.constituentTypes(t).every((a) => (a.flags & plain) !== 0 || checker.isArrayType(a))) return false;
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && ts.isTypeOfExpression(n.left) &&
        ts.isIdentifier(n.left.expression) && n.left.expression.text === name && ts.isStringLiteral(n.right) && n.right.text === "object") {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(body);
  return found;
}

export function computeJsDocParamPlans(program: ts.Program, checker: ts.TypeChecker): void {
  if (computed.has(program)) return;
  computed.add(program);
  const decls: ts.FunctionDeclaration[] = [];
  const byName = new Map<string, ts.Identifier[]>();
  const names = new Set<string>();
  const untype = (p: ts.ParameterDeclaration & { name: ts.Identifier }): void => {
    JSDOC_UNTYPED_EMITTERS.add(p);
    let untyped = JSDOC_UNTYPED_NAMES.get(program);
    if (untyped === undefined) JSDOC_UNTYPED_NAMES.set(program, (untyped = new Set()));
    untyped.add(p.name.text);
  };
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    const js = isJsSourceFile(sf);
    const stack: ts.Node[] = [sf];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (js && ts.isFunctionDeclaration(n) && n.name !== undefined && n.body !== undefined && n.parameters.some((p) => claimOf(checker, p) !== null)) {
        decls.push(n);
        names.add(n.name.text);
      }
      // A method, constructor or function value has callers the program cannot list, so its emitter claim is never proven.
      if (js && (ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n)) && n.body !== undefined) {
        for (const p of n.parameters) {
          if (typeof claimOf(checker, p) !== "object" || claimOf(checker, p) === null) continue;
          untype(p as ts.ParameterDeclaration & { name: ts.Identifier });
          JSDOC_PARAM_PLANS.set(p, "dyn");
          JSDOC_ESCAPING_FNS.add(n);
        }
      }
      // `@param {(String|String[])} [protocols]` on ws's constructor, whose body then takes the options object passed in that
      // position (`typeof protocols === 'object'`): the body itself says other values arrive, so the claim types nothing. The
      // checker error on such an argument is dropped (program.ts), so this has to cover every function form that one does.
      if (js && ts.isFunctionLike(n) && "body" in n && n.body !== undefined) {
        for (const p of n.parameters) {
          if (!ts.isIdentifier(p.name) || !bodyAcceptsOtherObjects(checker, p, n.body)) continue;
          untype(p as ts.ParameterDeclaration & { name: ts.Identifier });
          JSDOC_PARAM_PLANS.set(p, "dyn");
        }
      }
      if (ts.isIdentifier(n)) {
        const list = byName.get(n.text);
        if (list === undefined) byName.set(n.text, [n]);
        else list.push(n);
      }
      ts.forEachChild(n, (c) => {
        stack.push(c);
      });
    }
  }
  // An argument that is itself an untyped emitter parameter proves nothing about the parameter it reaches, so the decisions repeat until none is added.
  let grew = false;
  const passesUntyped = (arg: ts.Expression): boolean => {
    if (!ts.isIdentifier(arg)) return false;
    const s = checker.getSymbolAtLocation(arg);
    const d = s === undefined ? undefined : checker.valueDeclarationOf(s);
    return d !== undefined && JSDOC_UNTYPED_EMITTERS.has(d);
  };
  const decide = (decl: ts.FunctionDeclaration): void => {
    const sym = checker.getSymbolAtLocation(decl.name!);
    if (sym === undefined) return;
    let escapes = decl.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword || m.kind === ts.SyntaxKind.DefaultKeyword) === true;
    const calls: { arguments: readonly ts.Expression[] }[] = [];
    let listed = false; // `module.exports = { f }`: the shorthand's own symbol is the property's, so the walk below does not see it
    for (const id of byName.get(decl.name!.text) ?? []) {
      if (id === decl.name) continue;
      if (id.parent !== undefined && ts.isShorthandPropertyAssignment(id.parent) && checker.getShorthandAssignmentValueSymbol(id.parent) === sym) listed = true;
      let target = checker.getSymbolAtLocation(id);
      if (target !== undefined && (target.flags & ts.SymbolFlags.Alias) !== 0) target = checker.getAliasedSymbol(target);
      if (target !== sym) continue;
      const par = id.parent;
      if (par !== undefined && ts.isCallExpression(par) && par.expression === id) {
        calls.push(par);
        continue;
      }
      escapes = true;
      // `process.nextTick(resume, socket)` calls it with the trailing arguments: they are call-site values too.
      if (par !== undefined && ts.isCallExpression(par) && par.arguments[0] === id) {
        const skip = scheduledArgsStart(par.expression);
        if (skip !== null) calls.push({ arguments: par.arguments.slice(skip) });
      }
    }
    if (escapes) JSDOC_ESCAPING_FNS.add(decl);
    decl.parameters.forEach((p, i) => {
      const claim = claimOf(checker, p);
      if (claim === null) return;
      let extra: "ok" | "undef" | "other" = "ok";
      for (const call of calls) {
        if (call.arguments.some((a) => ts.isSpreadElement(a))) {
          extra = "other";
          break;
        }
        const arg = call.arguments[i];
        const m = arg === undefined ? "undef" : typeof claim === "object" && passesUntyped(arg) ? "other" : meets(checker, checker.getTypeAtLocation(arg), claim);
        if (m === "other") {
          extra = "other";
          break;
        }
        if (m === "undef") extra = "undef";
      }
      // A defaulted slot already takes undefined: only another kind of value, or a caller the program cannot see, moves it.
      // It is not a slot plan: retype-pin.ts re-serves such a parameter untyped.
      if (p.initializer !== undefined) {
        if (extra === "other" || escapes || listed) UNPROVEN_DEFAULTS.add(p);
        return;
      }
      // (an omitted or escaping emitter keeps its slot: only a value of another representation moves it)
      if (typeof claim === "object" && extra !== "other") return;
      const plan: JsDocParamPlan = extra === "other" ? (escapes ? "undef" : "dyn") : extra === "undef" || escapes ? "undef" : "keep";
      if (plan !== "keep") JSDOC_PARAM_PLANS.set(p, plan);
      if (plan !== "keep" && typeof claim === "object" && !JSDOC_UNTYPED_EMITTERS.has(p)) {
        untype(p as ts.ParameterDeclaration & { name: ts.Identifier });
        grew = true;
      }
    });
  };
  do {
    grew = false;
    for (const decl of decls) decide(decl);
  } while (grew);
  planOmittedMethodParams(program, checker, byName);
  widenReturns(program, checker, byName);
}

/** A required, annotated parameter claimed to be numbers, strings, booleans or a `Function`, alone or in a union (`{ Number | String }`). */
function scalarsOnly(checker: ts.TypeChecker, p: ts.ParameterDeclaration): boolean {
  if (!ts.isIdentifier(p.name) || p.dotDotDotToken || p.questionToken || p.initializer || p.name.text === "this") return false;
  const scalar = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike;
  const t = checker.getTypeAtLocation(p.name);
  return (t.isUnionType() ? ts.constituentTypes(t) : [t]).every((part) => (part.flags & scalar) !== 0 || part.getSymbol()?.name === "Function");
}

/** A scalar claim on a METHOD parameter that a call of the program leaves out (`buff.writeUInt8(1)` against `@param offset {Number}`), or hands on from a
 * parameter that may itself be left out (`return this._write(value, offset)`): the slot takes undefined, as Node runs it. Only a parameter some call
 * proves undefined for moves; the plan is the function declarations' "undef". */
function planOmittedMethodParams(program: ts.Program, checker: ts.TypeChecker, byName: Map<string, ts.Identifier[]>): void {
  const params: { p: ts.ParameterDeclaration; index: number; calls: ts.CallExpression[] }[] = [];
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || !isJsSourceFile(sf)) continue;
    const stack: ts.Node[] = [sf];
    while (stack.length > 0) {
      const n = stack.pop()!;
      ts.forEachChild(n, (c) => {
        stack.push(c);
      });
      if (!ts.isMethodDeclaration(n) || n.body === undefined || !ts.isIdentifier(n.name)) continue;
      const claimed = n.parameters.map((p, index) => ({ p, index })).filter(({ p }) => scalarsOnly(checker, p));
      if (claimed.length === 0) continue;
      const sym = checker.getSymbolAtLocation(n.name);
      if (sym === undefined) continue;
      const calls: ts.CallExpression[] = [];
      for (const id of byName.get(n.name.text) ?? []) {
        const access = id.parent;
        if (access === undefined || !ts.isPropertyAccessExpression(access) || access.name !== id) continue;
        const call = access.parent;
        if (call === undefined || !ts.isCallExpression(call) || call.expression !== access) continue;
        const target = checker.getSymbolAtLocation(id);
        if (target === undefined || (target !== sym && checker.valueDeclarationOf(target) !== n)) continue;
        if (!call.arguments.some((a) => ts.isSpreadElement(a))) calls.push(call);
      }
      for (const c of claimed) params.push({ ...c, calls });
    }
  }
  const forwardsUndefined = (arg: ts.Expression): boolean => {
    const e = unwrap(arg);
    if (!ts.isIdentifier(e)) return false;
    const s = checker.getSymbolAtLocation(e);
    const d = s === undefined ? undefined : checker.valueDeclarationOf(s);
    return d !== undefined && JSDOC_PARAM_PLANS.has(d);
  };
  let grew = true;
  while (grew) {
    grew = false;
    for (const { p, index, calls } of params) {
      if (JSDOC_PARAM_PLANS.has(p)) continue;
      if (calls.some((call) => call.arguments[index] === undefined || forwardsUndefined(call.arguments[index]!))) {
        JSDOC_PARAM_PLANS.set(p, "undef");
        grew = true;
      }
    }
  }
}

/** Where the callback's own arguments start in `process.nextTick(f, ...)`, `setImmediate(f, ...)` or `setTimeout(f, ms, ...)`. */
function scheduledArgsStart(callee: ts.Expression): number | null {
  if (ts.isIdentifier(callee)) return callee.text === "setImmediate" ? 1 : callee.text === "setTimeout" || callee.text === "setInterval" ? 2 : null;
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "process" &&
    callee.name.text === "nextTick" ? 1 : null;
}

function scalarClaim(t: ts.Type): boolean {
  return !t.isUnionType() && (t.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)) !== 0;
}

function unwrap(e: ts.Expression): ts.Expression {
  let n = e;
  while (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n)) n = n.expression;
  return n;
}

/** Fixpoint over the program's JS function declarations that claim a scalar return. */
function widenReturns(program: ts.Program, checker: ts.TypeChecker, byName: Map<string, ts.Identifier[]>): void {
  const cands: ts.FunctionDeclaration[] = [];
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || !isJsSourceFile(sf)) continue;
    const stack: ts.Node[] = [sf];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (ts.isFunctionDeclaration(n) && n.name !== undefined && n.body !== undefined && ts.isBlock(n.body) && n.asteriskToken === undefined) {
        const sig = checker.getSignatureFromDeclaration(n);
        if (sig !== undefined && scalarClaim(checker.getReturnTypeOfSignature(sig))) cands.push(n);
      }
      ts.forEachChild(n, (c) => {
        stack.push(c);
      });
    }
  }
  if (cands.length === 0) return;
  const declOfCall = (call: ts.CallExpression): ts.FunctionDeclaration | undefined => {
    if (!ts.isIdentifier(call.expression)) return undefined;
    const sym = checker.getSymbolAtLocation(call.expression);
    const d = sym === undefined ? undefined : checker.valueDeclarationOf(sym);
    return d !== undefined && ts.isFunctionDeclaration(d) ? d : undefined;
  };
  const widenedValue = (e: ts.Expression): boolean => {
    const n = unwrap(e);
    if (ts.isCallExpression(n)) {
      const d = declOfCall(n);
      return d !== undefined && JSDOC_WIDENED_RETURNS.has(d);
    }
    if (ts.isIdentifier(n)) {
      const sym = checker.getSymbolAtLocation(n);
      const d = sym === undefined ? undefined : checker.valueDeclarationOf(sym);
      // A parameter whose claim the program does not prove (JSDOC_PARAM_PLANS) is the checked-dynamic value: returned as is, it may be undefined.
      if (d !== undefined && ts.isParameter(d) && JSDOC_PARAM_PLANS.has(d)) return true;
      if (d !== undefined && ts.isVariableDeclaration(d) && d.initializer !== undefined && scalarClaim(checker.getTypeAtLocation(d.name))) {
        const init = unwrap(d.initializer);
        if (ts.isCallExpression(init)) {
          const dd = declOfCall(init);
          return dd !== undefined && JSDOC_WIDENED_RETURNS.has(dd);
        }
      }
    }
    return false;
  };
  const mayBeUndefined = (e: ts.Expression): boolean => {
    const t = checker.getTypeAtLocation(e);
    return t.isUnionType() && ts.constituentTypes(t).some((p) => (p.flags & ts.TypeFlags.Undefined) !== 0);
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const decl of cands) {
      if (JSDOC_WIDENED_RETURNS.has(decl)) continue;
      let hit = false;
      const walk = (n: ts.Node): void => {
        if (hit) return;
        if (ts.isReturnStatement(n)) {
          if (n.expression === undefined || widenedValue(n.expression) || mayBeUndefined(n.expression)) hit = true;
          return;
        }
        if (ts.isFunctionLike(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n)) return;
        ts.forEachChild(n, walk);
      };
      ts.forEachChild(decl.body!, walk);
      if (hit) {
        JSDOC_WIDENED_RETURNS.add(decl);
        changed = true;
      }
    }
  }
  void byName;
}
