/** Destructuring a checked-dynamic (`any`) value, one engine for declarations, parameters, assignments, for-of heads and catch bindings.
 *
 * Object patterns: RequireObjectCoercible with V8's text, then per element, in source order: the key (a computed key evaluates once, here), the
 * target reference for a member target, one keyed read, the default only when that read answered undefined, the binding. Rest takes the own
 * enumerable keys the pattern did not name.
 *
 * Array patterns: the iterator protocol. One step per position (holes included), a rest element drains, and IteratorClose runs when the pattern
 * finishes before the iterator does, also when a default or a binding throws. */
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { BOOL, DYN, F64, STRING, VOID, type IrExpr, type IrStmt, type SrcLoc } from "../../ir/nodes.js";
import { dynUndefinedExpr } from "./lowerer.js";
import { locOf } from "../program.js";
import { lowerAssignTargetInto, patternKeyNameOf } from "./lower-stmts.js";

export type DynPattern = ts.ObjectBindingPattern | ts.ArrayBindingPattern | ts.ObjectLiteralExpression | ts.ArrayLiteralExpression;

/** How V8 names the source in "Cannot destructure ... of 'X'": a spelled expression, the value itself (parameters), or nothing (nested). */
export type DynSource = { kind: "spelled"; text: string } | { kind: "value" } | { kind: "nested"; outer?: { text: string; prop: string } };

interface Element {
  node: ts.Node;
  rest: boolean;
  /** null for array positions and rest elements. */
  key: ts.PropertyName | null;
  /** null for an elision. A BindingName declares; an Expression is an assignment target. */
  target: { binding: ts.BindingName } | { assign: ts.Expression; shorthand?: ts.ShorthandPropertyAssignment } | null;
  dflt: ts.Expression | null;
}

export function dynSourceSpelling(e: ts.Expression): string {
  let x = e;
  while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isTypeAssertion(x) || ts.isNonNullExpression(x) || ts.isSatisfiesExpression(x)) x = x.expression;
  if (ts.isIdentifier(x)) return x.text;
  if (x.kind === ts.SyntaxKind.ThisKeyword) return "this";
  if (ts.isPropertyAccessExpression(x)) return `${dynSourceSpelling(x.expression)}.${x.name.text}`;
  if (ts.isElementAccessExpression(x) && ts.isStringLiteralLike(x.argumentExpression)) {
    return `${dynSourceSpelling(x.expression)}.${x.argumentExpression.text}`;
  }
  if (ts.isCallExpression(x)) return `${dynSourceSpelling(x.expression)}(...)`;
  return "(intermediate value)";
}

function assignTargetOf(node: ts.Node, e: ts.Expression): Element {
  let t = e;
  let dflt: ts.Expression | null = null;
  if (ts.isBinaryExpression(t) && t.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    dflt = t.right;
    t = t.left;
  }
  return { node, rest: false, key: null, target: { assign: t }, dflt };
}

function elementsOf(L: Lowerer, pattern: DynPattern): Element[] {
  if (ts.isObjectBindingPattern(pattern) || ts.isArrayBindingPattern(pattern)) {
    const object = ts.isObjectBindingPattern(pattern);
    return pattern.elements.map((el): Element => {
      if (ts.isOmittedExpression(el) || el.name === undefined) return { node: el, rest: false, key: null, target: null, dflt: null };
      const rest = el.dotDotDotToken !== undefined;
      const key = object && !rest ? ((el.propertyName ?? el.name) as ts.PropertyName) : null;
      return { node: el, rest, key, target: { binding: el.name }, dflt: el.initializer ?? null };
    });
  }
  if (ts.isArrayLiteralExpression(pattern)) {
    return pattern.elements.map((el): Element => {
      if (ts.isOmittedExpression(el)) return { node: el, rest: false, key: null, target: null, dflt: null };
      if (ts.isSpreadElement(el)) return { node: el, rest: true, key: null, target: { assign: el.expression }, dflt: null };
      return assignTargetOf(el, el);
    });
  }
  return pattern.properties.map((p): Element => {
    if (ts.isSpreadAssignment(p)) return { node: p, rest: true, key: null, target: { assign: p.expression }, dflt: null };
    if (ts.isShorthandPropertyAssignment(p)) {
      return { node: p, rest: false, key: p.name as ts.Identifier, target: { assign: p.name as ts.Identifier, shorthand: p }, dflt: p.objectAssignmentInitializer ?? null };
    }
    if (!ts.isPropertyAssignment(p)) L.unsupported("SC1031", p, "destructuring assignment with getter/setter or method properties");
    return { ...assignTargetOf(p, p.initializer), key: p.name };
  });
}

export function lowerDynPattern(
  L: Lowerer,
  pattern: DynPattern,
  srcRef: () => IrExpr,
  isLet: boolean,
  out: IrStmt[],
  source: DynSource,
  iterSpell: string,
  straight = false,
): void {
  if (ts.isArrayBindingPattern(pattern) || ts.isArrayLiteralExpression(pattern)) {
    lowerDynArray(L, pattern, srcRef, isLet, out, iterSpell, straight);
  } else {
    lowerDynObject(L, pattern, srcRef, isLet, out, source, straight);
  }
}

/** The default, evaluated only when the value read is undefined. */
function withDefault(L: Lowerer, el: Element, value: IrExpr, out: IrStmt[]): IrExpr {
  if (el.dflt === null) return value;
  const loc = locOf(el.node);
  const read = L.declareHiddenLocal("%dread", DYN);
  out.push({ kind: "varDecl", localId: read.id, init: value, loc });
  const ref = (): IrExpr => ({ kind: "varRef", localId: read.id, type: DYN, loc });
  const dflt = dynDefault(L, el.dflt);
  if (dflt.type.kind !== "dyn") {
    L.unsupported("SC1031", el.dflt, `defaults of '${L.fmt(dflt.type)}' type over checked-dynamic sources (the value cannot convert into the checked-dynamic tree)`);
  }
  return { kind: "ternary", cond: { kind: "dynTest", test: "undefined", value: ref(), type: BOOL, loc }, then: dflt, else_: ref(), type: DYN, loc };
}

/** Writes one element's value into its target. `value` emits the read (and default) into `out` at the moment JS performs it. */
function store(L: Lowerer, el: Element, value: () => IrExpr, isLet: boolean, out: IrStmt[], straight: boolean, outer?: { text: string; prop: string }): void {
  const target = el.target!;
  const nested = (node: DynPattern): void => {
    const loc = locOf(node);
    const tmp = L.declareHiddenLocal("%destr", DYN);
    out.push({ kind: "varDecl", localId: tmp.id, init: value(), loc });
    lowerDynPattern(L, node, () => ({ kind: "varRef", localId: tmp.id, type: DYN, loc }), isLet, out, { kind: "nested", ...(outer !== undefined ? { outer } : {}) }, "", straight);
  };
  if ("binding" in target) {
    const name = target.binding;
    if (ts.isIdentifier(name)) L.bindPatternTarget(name, value(), isLet, out);
    else nested(name);
    return;
  }
  let t = target.assign;
  while (ts.isParenthesizedExpression(t)) t = t.expression;
  if (ts.isObjectLiteralExpression(t) || ts.isArrayLiteralExpression(t)) {
    nested(t);
    return;
  }
  if (!ts.isIdentifier(t)) {
    lowerAssignTargetInto(L, out, t, el.node, null, () => value());
    return;
  }
  let binding: { id: string; type: IrExpr["type"] } | null;
  if (target.shorthand !== undefined) {
    const symbol = L.checker.getShorthandAssignmentValueSymbol(target.shorthand) ?? null;
    const local = symbol ? L.resolveKey(symbol, t) : null;
    const g = symbol ? L.globalsBySymbol.get(symbol) : undefined;
    binding = local ? { id: local.id, type: local.type } : g ? { id: g.id, type: g.type } : null;
  } else {
    binding = L.resolveWritable(t);
  }
  if (binding === null) L.rejectUnresolved(t, `assignment to '${t.text}' (not a writable local or module global)`);
  out.push({ kind: "assign", localId: binding.id, value: L.coerceInto(el.node, value(), binding.type), loc: locOf(el.node) });
}

function checkCoercible(L: Lowerer, pattern: DynPattern, elements: Element[], srcRef: () => IrExpr, out: IrStmt[], source: DynSource, straight: boolean): void {
  const loc = locOf(pattern);
  const first = elements[0];
  let firstProp: string | undefined;
  if (first !== undefined && !first.rest && first.key !== null && !ts.isComputedPropertyName(first.key)) {
    firstProp = patternKeyNameOf(L, first.key) ?? undefined;
  }
  const check = (spelling: string): IrStmt => ({
    kind: "exprStmt",
    expr: { kind: "dynDestrCheck", value: srcRef(), spelling, ...(firstProp !== undefined ? { firstProp } : {}), type: DYN, loc },
    loc,
  });
  // A nested source's first keyed read throws Node's own text ("Cannot read properties of ..."): only a pattern that reads no named key needs the check.
  if (source.kind === "nested" && firstProp !== undefined) return;
  // With no key of its own to name, V8 names the outer property the nested pattern hangs from.
  if (source.kind === "nested" && source.outer !== undefined) {
    const { text, prop } = source.outer;
    out.push({ kind: "exprStmt", expr: { kind: "dynDestrCheck", value: srcRef(), spelling: text, firstProp: prop, type: DYN, loc }, loc });
    return;
  }
  if (source.kind === "spelled") {
    out.push(check(source.text));
    return;
  }
  if (straight) L.unsupported("SC1031", pattern, "a nested pattern reading no named property inside a destructuring assignment used as a value");
  out.push({ kind: "if", cond: { kind: "dynTest", test: "null", value: srcRef(), type: BOOL, loc }, then: [check("object null")], else_: null, loc });
  out.push(check("undefined"));
}

function lowerDynObject(L: Lowerer, pattern: DynPattern, srcRef: () => IrExpr, isLet: boolean, out: IrStmt[], source: DynSource, straight: boolean): void {
  const elements = elementsOf(L, pattern);
  checkCoercible(L, pattern, elements, srcRef, out, source, straight);
  const hasRest = elements.some((e) => e.rest);
  const taken: IrExpr[] = [];
  for (const el of elements) {
    if (el.target === null) continue;
    const loc: SrcLoc = locOf(el.node);
    if (el.rest) {
      const skip: IrExpr = { kind: "dynArrLit", elems: taken, type: DYN, loc };
      store(L, el, () => ({ kind: "libCall", fn: "dyn.restOf", args: [srcRef(), skip], type: DYN, loc }), isLet, out, straight);
      continue;
    }
    const prop = el.key!;
    const folded = patternKeyNameOf(L, prop);
    let key: IrExpr;
    if (folded !== null) {
      key = { kind: "strLit", value: folded, type: STRING, loc };
    } else {
      if (!ts.isComputedPropertyName(prop)) L.unsupported("SC1031", el.node, "destructuring with this property name");
      let k = L.lowerExpr(prop.expression);
      if (k.type.kind === "f64" || k.type.kind === "dyn" || k.type.kind === "bool") k = L.ensureString(k, prop.expression);
      if (k.type.kind !== "string") L.unsupported("SC1031", el.node, `computed keys of '${L.fmt(k.type)}' type in destructuring`);
      const tmp = L.declareHiddenLocal("%dkey", STRING);
      out.push({ kind: "varDecl", localId: tmp.id, init: k, loc });
      key = { kind: "varRef", localId: tmp.id, type: STRING, loc };
    }
    if (hasRest) taken.push(L.coerceInto(el.node, key, DYN));
    store(L, el, () => withDefault(L, el, { kind: "dynKeyGet", key, value: srcRef(), type: DYN, loc }, out), isLet, out, straight,
      source.kind === "spelled" && folded !== null ? { text: source.text, prop: folded } : undefined);
  }
}

/** The placeholder a hoisted local holds until its assignment inside the try block. */
function unsetValue(L: Lowerer, type: IrExpr["type"], loc: SrcLoc): IrExpr | null {
  if (type.kind === "dyn") return dynUndefinedExpr(loc);
  if (type.kind === "string") return { kind: "strLit", value: "", type, loc };
  if (type.kind === "f64") return { kind: "numLit", value: 0, type, loc };
  if (type.kind === "bool") return { kind: "boolLit", value: false, type, loc };
  return L.unassignedSlotInit(type, loc);
}

/** A default's value as a dynamic value. An array literal is contextually typed by a nested pattern (`[r = 3] = []` types `[]` as a tuple),
 * so it is built here element by element. */
function dynDefault(L: Lowerer, e: ts.Expression): IrExpr {
  if (ts.isArrayLiteralExpression(e) && e.elements.every((x) => !ts.isSpreadElement(x) && !ts.isOmittedExpression(x))) {
    return { kind: "dynArrLit", elems: e.elements.map((x) => dynDefault(L, x)), type: DYN, loc: locOf(e) };
  }
  return L.coerceInto(e, L.lowerExpr(e), DYN);
}

/** An identifier target that takes the value as it is: the assignment cannot throw. */
function plainDynTarget(L: Lowerer, el: Element): boolean {
  if (el.target === null || !("assign" in el.target) || !ts.isIdentifier(el.target.assign)) return false;
  return L.resolveWritable(el.target.assign)?.type.kind === "dyn";
}

function lowerDynArray(L: Lowerer, pattern: DynPattern, srcRef: () => IrExpr, isLet: boolean, out: IrStmt[], iterSpell: string, straight: boolean): void {
  const loc = locOf(pattern);
  const it = L.declareHiddenLocal("%diter", DYN);
  out.push({
    kind: "varDecl",
    localId: it.id,
    init: { kind: "libCall", fn: "dyn.iterOpen", args: [srcRef(), { kind: "strLit", value: iterSpell, type: STRING, loc }], type: DYN, loc },
    loc,
  });
  const itRef = (): IrExpr => ({ kind: "varRef", localId: it.id, type: DYN, loc });
  const body: IrStmt[] = [];
  const elements = elementsOf(L, pattern);
  if (straight && !elements.every((el) => el.target === null || (!el.rest && el.dflt === null && plainDynTarget(L, el)))) {
    L.unsupported("SC1031", pattern, "an array destructuring assignment over 'any' used as a value, with a default, a rest element, a nested pattern or a typed target (write it as its own statement)");
  }
  elements.forEach((el, i) => {
    const at = (): IrExpr => ({ kind: "numLit", value: i, type: F64, loc });
    const step = (index: () => IrExpr): IrExpr => ({ kind: "libCall", fn: "dyn.iterStep", args: [itRef(), index()], type: BOOL, loc });
    const val = (index: () => IrExpr): IrExpr => ({ kind: "libCall", fn: "dyn.iterVal", args: [itRef(), index()], type: DYN, loc });
    if (el.target === null) {
      body.push({ kind: "exprStmt", expr: step(at), loc });
      return;
    }
    if (el.rest) {
      store(L, el, () => {
        const arr = L.declareHiddenLocal("%drest", DYN);
        const idx = L.declareHiddenLocal("%didx", F64);
        idx.mutable = true;
        const arrRef = (): IrExpr => ({ kind: "varRef", localId: arr.id, type: DYN, loc });
        const idxRef = (): IrExpr => ({ kind: "varRef", localId: idx.id, type: F64, loc });
        out.push({ kind: "varDecl", localId: arr.id, init: { kind: "dynArrLit", elems: [], type: DYN, loc }, loc });
        out.push({ kind: "varDecl", localId: idx.id, init: at(), loc });
        body.push({
          kind: "while",
          cond: step(idxRef),
          body: [
            { kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.packPush", args: [arrRef(), val(idxRef)], type: VOID, loc }, loc },
            { kind: "assign", localId: idx.id, value: { kind: "bin", op: "+", left: idxRef(), right: { kind: "numLit", value: 1, type: F64, loc }, type: F64, loc }, loc },
          ],
          loc,
        });
        return arrRef();
      }, isLet, body, straight);
      return;
    }
    store(L, el, () => withDefault(L, el, { kind: "ternary", cond: step(at), then: val(at), else_: dynUndefinedExpr(loc), type: DYN, loc }, body), isLet, body, straight);
  });
  const close: IrStmt = { kind: "exprStmt", expr: { kind: "libCall", fn: "dyn.iterClose", args: [itRef()], type: BOOL, loc }, loc };
  // An assignment used as a value is straight-line code: no try block. Its elements were proven unable to throw between two steps.
  if (straight) {
    out.push(...body, close);
    return;
  }
  // The try block is a scope of its own in the emitted code: every local the elements declare is declared outside it and assigned inside.
  const guarded = body.map((s): IrStmt => {
    if (s.kind !== "varDecl" || s.init === null) return s;
    const local = L.ctx.locals.find((l) => l.id === s.localId)!;
    local.mutable = true;
    const unset = unsetValue(L, local.type, s.loc);
    if (unset === null) return L.unsupported("SC1031", pattern, `an array pattern over 'any' binding a '${L.fmt(local.type)}' value`);
    out.push({ kind: "varDecl", localId: s.localId, init: unset, loc: s.loc });
    return { kind: "assign", localId: s.localId, value: s.init, loc: s.loc };
  });
  out.push({
    kind: "tryCatch",
    tryBody: guarded,
    catchBody: null,
    catchLocalId: null,
    finallyBody: [close],
    loc,
  });
}
