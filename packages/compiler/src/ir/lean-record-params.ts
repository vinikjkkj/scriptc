// A callback typed `(field: Field, ...)` that an untyped caller invokes gets
// `field` converted from dynamic to record on every call: every member checked,
// every function member wrapped in an adapter closure, and the whole record
// freed afterwards. A body that only reads a few members needs none of that.
//
// This pass gives such a closure a second body whose parameter stays dynamic:
// the members it reads are read from the dynamic object, and the record is
// built only where the whole value is handed on. The call thunk takes that
// body when the argument is a plain object whose every member already has the
// right kind (scr_dyn_plain_shape), and the ordinary converting body otherwise,
// so every refusal, accessor and inherited member behaves as before.
//
// The record is a copy taken at entry, so the second body is only equal to the
// first while nothing can change the object in between: every read and every
// hand-over must come before the first node that can run other code.
import {
  DYN,
  typeKey,
  type IrExpr,
  type IrFunction,
  type IrLeanMember,
  type IrModule,
  type IrRecordShape,
  type IrStmt,
  type IrType,
} from "./nodes.js";

/* The bits of a member mask: the dynamic kinds the plain-object check admits
 * (scr_runtime.h, SCR_PLAIN_*). */
const PLAIN_UNDEF = 1;
const PLAIN_NULL = 2;
const PLAIN_BOOL = 4;
const PLAIN_NUM = 8;
const PLAIN_STR = 16;
const PLAIN_FUNC = 32;
const PLAIN_ANY = 64;
const PLAIN_ABSENT = 128;

/** Expression kinds that run no code of the program's and write nothing. */
const INERT = new Set<string>([
  "varRef",
  "strLit",
  "numLit",
  "boolLit",
  "unitLit",
  "unionWrap",
  "unionNarrow",
  "unionIsTag",
  "unionEq",
  "unary",
  "binary",
  "logical",
  "strEq",
  "strConcat",
  "strCmp",
  "ternary",
  "toBool",
]);

interface Scan {
  /** The parameter's local id. */
  id: string;
  /** Other code may already have run on this path. */
  dirty: boolean;
  /** Function members read so far may only be CALLED (see scanExpr). */
  shape: IrRecordShape;
  reads: Set<string>;
  handovers: number;
}

class Refuse extends Error {}

/** The member `e` reads from the parameter: a field read, or the two-way read
 * a view shape lowers to (`recordIsView(p) ? <read the object> : p.field`). */
function memberRead(e: IrExpr, id: string): string | null {
  const own = (x: IrExpr): boolean => x.kind === "varRef" && x.localId === id;
  if (e.kind === "recordGet") return own(e.obj) ? e.field : null;
  if (e.kind === "ternary" && e.cond.kind === "recordIsView" && own(e.cond.obj)) {
    return e.else_.kind === "recordGet" && own(e.else_.obj) ? e.else_.field : null;
  }
  return null;
}

function memberMask(mod: IrModule, t: IrType): number | null {
  switch (t.kind) {
    case "bool":
      return PLAIN_BOOL;
    case "f64":
      return PLAIN_NUM;
    case "string":
      return PLAIN_STR;
    case "func":
      return PLAIN_FUNC;
    case "dyn":
      return PLAIN_ANY | PLAIN_ABSENT;
    case "nullT":
      return PLAIN_NULL;
    case "undefinedT":
      return PLAIN_UNDEF | PLAIN_ABSENT;
    case "union": {
      const u = (mod.unions ?? []).find((x) => x.id === t.unionId);
      if (u === undefined) return null;
      let mask = 0;
      for (const arm of u.arms) {
        const k = arm.kind;
        if (k === "bool") mask |= PLAIN_BOOL;
        else if (k === "f64") mask |= PLAIN_NUM;
        else if (k === "string") mask |= PLAIN_STR;
        else if (k === "nullT") mask |= PLAIN_NULL;
        else if (k === "undefinedT") mask |= PLAIN_UNDEF | PLAIN_ABSENT;
        else return null;
      }
      return mask;
    }
    default:
      return null;
  }
}

/** Every IrExpr directly below `node`, in evaluation (property) order. */
function children(node: object, out: IrExpr[] = []): IrExpr[] {
  for (const [key, v] of Object.entries(node)) {
    if (key === "type" || key === "loc" || v === null || typeof v !== "object") continue;
    if (Array.isArray(v)) {
      for (const item of v) if (item !== null && typeof item === "object") below(item as object, out);
    } else below(v as object, out);
  }
  return out;
}
function below(v: object, out: IrExpr[]): void {
  if (typeof (v as { kind?: unknown }).kind === "string") out.push(v as IrExpr);
  else children(v, out);
}

function mentions(node: object, id: string): boolean {
  for (const [key, v] of Object.entries(node)) {
    if (key === "type" || key === "loc") continue;
    if (v === id) return true;
    if (v !== null && typeof v === "object" && mentions(v as object, id)) return true;
  }
  return false;
}

/** `calleeOf` is set while scanning the callee of a call: the one place a
 * function member may be read, since its adapter is a new value per read. */
function scanExpr(e: IrExpr, s: Scan, asCallee = false): void {
  const field = memberRead(e, s.id);
  if (field !== null) {
    if (s.dirty) throw new Refuse(`reads .${field} after other code may have run`);
    if (e.type.kind === "func" && !asCallee) throw new Refuse(`keeps the function member .${field}`);
    s.reads.add(field);
    return;
  }
  if (e.kind === "varRef") {
    if (e.localId === s.id) throw new Refuse("uses the whole value outside a returned call");
    return;
  }
  if (e.kind === "closure" && e.captures.includes(s.id)) throw new Refuse("captured");
  if (e.kind === "callValue") {
    scanExpr(e.callee, s, true);
    for (const a of e.args) scanExpr(a, s);
    s.dirty = true;
    return;
  }
  for (const c of children(e)) scanExpr(c, s);
  if (!INERT.has(e.kind)) {
    if (process.env["SCRIPTC_LEAN_PARAM_WHY"] !== undefined && !s.dirty) console.error(`leanparam: dirty after ${e.kind}`);
    s.dirty = true;
  }
}

/** `return f(..., p, ...)`: the record is built for the call and nothing runs
 * between it and the end of the function. */
function handover(e: IrExpr, s: Scan): boolean {
  if (e.kind !== "callValue") return false;
  if (!e.args.some((a) => a.kind === "varRef" && a.localId === s.id)) return false;
  if (s.dirty) throw new Refuse("hands the value on after other code may have run");
  if (e.callee.kind !== "varRef" && !children(e.callee).every((c) => c.kind === "varRef")) throw new Refuse("computed callee");
  if (e.args.some((a) => a.kind !== "varRef")) throw new Refuse("computed argument beside the value");
  if (mentions(e.callee, s.id)) throw new Refuse("calls a member with the value");
  if (e.args.filter((a) => a.kind === "varRef" && a.localId === s.id).length > 1) throw new Refuse("passes the value twice");
  s.handovers++;
  return true;
}

/** True when control can leave the list by falling through. */
function scanStmts(stmts: IrStmt[], s: Scan): boolean {
  for (const st of stmts) {
    switch (st.kind) {
      case "if": {
        scanExpr(st.cond, s);
        const before = s.dirty;
        const thenFalls = scanStmts(st.then, s);
        const thenDirty = s.dirty;
        s.dirty = before;
        const elseFalls = st.else_ === null ? true : scanStmts(st.else_, s);
        s.dirty = (thenFalls && thenDirty) || (elseFalls && s.dirty);
        if (!thenFalls && !elseFalls) return false;
        break;
      }
      case "return": {
        const value = (st as { value?: IrExpr | null }).value;
        if (value != null && !handover(value, s)) scanExpr(value, s);
        return false;
      }
      case "varDecl":
        if (st.localId === s.id) throw new Refuse("redeclared");
        if (st.init !== null) scanExpr(st.init, s);
        break;
      case "assign":
        if (st.localId === s.id) throw new Refuse("reassigned");
        scanExpr(st.value, s);
        break;
      case "exprStmt":
        scanExpr(st.expr, s);
        break;
      default:
        if (mentions(st, s.id)) throw new Refuse(`used inside a ${st.kind} statement`);
        s.dirty = true;
    }
  }
  return true;
}

function rewrite(node: unknown, id: string, shapeId: string): unknown {
  if (Array.isArray(node)) return node.map((n) => rewrite(n, id, shapeId));
  if (node === null || typeof node !== "object") return node;
  const e = node as IrExpr;
  const field = typeof e.kind === "string" ? memberRead(e, id) : null;
  if (field !== null) {
    const recv: IrExpr = { kind: "varRef", localId: id, type: DYN, loc: e.loc };
    const key: IrExpr = { kind: "strLit", value: field, type: { kind: "string" }, loc: e.loc };
    const read: IrExpr = { kind: "dynKeyGet", key, value: recv, type: DYN, loc: e.loc };
    return e.type.kind === "dyn" ? read : ({ kind: "dynCheck", value: read, type: e.type, loc: e.loc } satisfies IrExpr);
  }
  if (e.kind === "varRef" && e.localId === id) {
    return { kind: "dynCheck", value: { ...e, type: DYN }, type: { kind: "record", shapeId }, loc: e.loc } satisfies IrExpr;
  }
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(node as object)) out[key] = key === "type" || key === "loc" ? v : rewrite(v, id, shapeId);
  return out;
}

/** The closure values some expression actually builds. */
function closureTargets(node: unknown, out: Set<string>): void {
  if (node === null || typeof node !== "object") return;
  const e = node as { kind?: unknown; fnName?: unknown };
  if (e.kind === "closure" && typeof e.fnName === "string") out.add(e.fnName);
  for (const [key, v] of Object.entries(node as object)) if (key !== "type" && key !== "loc") closureTargets(v, out);
}

export function leanRecordParamsPass(mod: IrModule): void {
  const why = process.env["SCRIPTC_LEAN_PARAM_WHY"] !== undefined;
  const shapes = new Map((mod.records ?? []).map((r) => [r.id, r]));
  const values = new Set<string>();
  closureTargets(mod.functions, values);
  const added: IrFunction[] = [];
  for (const fn of mod.functions) {
    if (fn.captures === undefined || !values.has(fn.name)) continue;
    if (fn.async === true || fn.generator !== undefined || fn.restParam === true) continue;
    for (let i = 0; i < fn.params.length; i++) {
      const p = fn.params[i]!;
      if (p.type.kind !== "record") continue;
      const shape = shapes.get(p.type.shapeId);
      if (shape === undefined) continue;
      const members: IrLeanMember[] = [];
      for (const f of shape.fields) {
        const mask = memberMask(mod, f.type);
        if (mask === null || f.name.startsWith("%")) break;
        members.push({ name: f.name, mask });
      }
      if (members.length !== shape.fields.length || members.length === 0) continue;
      if (fn.locals.some((l) => l.id === p.localId && l.boxed === true)) continue;
      const s: Scan = { id: p.localId, dirty: false, shape, reads: new Set(), handovers: 0 };
      try {
        scanStmts(fn.body, s);
        if (s.reads.size === 0) throw new Refuse("reads no member");
      } catch (e) {
        if (!(e instanceof Refuse)) throw e;
        if (why) console.error(`leanparam: ${fn.name} param ${i} kept: ${e.message}`);
        continue;
      }
      const leanName = `${fn.name}%lean`;
      const lean: IrFunction = {
        ...fn,
        name: leanName,
        params: fn.params.map((q, j) => (j === i ? { ...q, type: DYN } : q)),
        locals: fn.locals.map((l) => (l.id === p.localId ? { ...l, type: DYN } : l)),
        body: rewrite(fn.body, p.localId, shape.id) as IrStmt[],
      };
      added.push(lean);
      (mod.leanThunks ??= []).push({
        fnName: fn.name,
        leanName,
        param: i,
        sigKey: typeKey({ kind: "func", params: fn.params.map((q) => q.type), ret: fn.returnType }),
        members,
      });
      if (why) console.error(`leanparam: ${fn.name} param ${i} reads ${[...s.reads].join(",")} of ${members.length}, handed on at ${s.handovers}`);
      break;
    }
  }
  mod.functions.push(...added);
}
