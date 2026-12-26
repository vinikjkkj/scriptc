// `f({ a: x, b: y, m() {} }, ...)` where `f` is a function VALUE builds an
// object and its method closures on every call. When the closure behind `f`
// has a plain-object body (lean-record-params.ts) that only reads data members
// of that parameter, none of them has to exist.
//
// For each such call site and candidate closure this pass builds a second body
// that takes the members read as parameters. The site evaluates the literal's
// data members and the other arguments as written, asks at run time whether the
// callee IS that closure and the values pass the parameter's member check, and
// calls the second body; otherwise it builds the literal from the values
// already evaluated and calls as before. Function members are expressions that
// only create a closure, so creating them later (or never) is unobservable.
//
// A point of the body that needs the whole object, or a function member,
// returns a sentinel before anything observable has happened, and the site
// then makes the full call from the start.
import {
  BOOL,
  DYN,
  type IrExpr,
  type IrFunction,
  type IrLeanThunk,
  type IrLocal,
  type IrModule,
  type IrStmt,
  type IrType,
  type SrcLoc,
} from "./nodes.js";

const PLAIN_FUNC = 32;
const PLAIN_ABSENT = 128;
const PROTO_NAMES = new Set(Object.getOwnPropertyNames(Object.prototype));

class Refuse extends Error {}

const F64: IrType = { kind: "f64" };
const STRING: IrType = { kind: "string" };

const lib = (fn: string, args: IrExpr[], type: IrType, loc: SrcLoc): IrExpr =>
  ({ kind: "libCall", fn, args, type, loc }) as unknown as IrExpr;
const str = (value: string, loc: SrcLoc): IrExpr => ({ kind: "strLit", value, type: STRING, loc }) as IrExpr;
const num = (value: number, loc: SrcLoc): IrExpr => ({ kind: "numLit", value, type: F64, loc }) as IrExpr;
const ref = (localId: string, type: IrType, loc: SrcLoc): IrExpr => ({ kind: "varRef", localId, type, loc }) as IrExpr;

function mentions(node: unknown, id: string): boolean {
  if (node === null || typeof node !== "object") return false;
  for (const [key, v] of Object.entries(node as object)) {
    if (key === "type" || key === "loc") continue;
    if (v === id) return true;
    if (mentions(v, id)) return true;
  }
  return false;
}

/** `p[key]` for a data member the caller passes as its own parameter. */
function substitute(node: unknown, id: string, members: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(node)) return node.map((n) => substitute(n, id, members));
  if (node === null || typeof node !== "object") return node;
  const e = node as { kind?: string; key?: { kind?: string; value?: string }; value?: { kind?: string; localId?: string }; loc?: SrcLoc };
  if (e.kind === "dynKeyGet" && e.value?.kind === "varRef" && e.value.localId === id && e.key?.kind === "strLit") {
    const local = members.get(e.key.value!);
    if (local !== undefined) return ref(local, DYN, e.loc!);
  }
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(node as object)) out[key] = key === "type" || key === "loc" ? v : substitute(v, id, members);
  return out;
}

interface Bail {
  used: boolean;
  unsafe: string | null;
}

/** Cut each statement that still needs the parameter down to the sentinel. */
function cut(stmts: IrStmt[], id: string, own: ReadonlySet<string>, b: Bail): IrStmt[] {
  const out: IrStmt[] = [];
  for (const st of stmts) {
    const bail = (): IrStmt => {
      b.used = true;
      return { kind: "return", value: lib("dyn.sinkBail", [], DYN, st.loc), loc: st.loc } as IrStmt;
    };
    if (st.kind === "if") {
      if (mentions(st.cond, id)) {
        out.push(bail());
        return out;
      }
      out.push({ ...st, then: cut(st.then, id, own, b), else_: st.else_ === null ? null : cut(st.else_, id, own, b) });
      continue;
    }
    if (mentions(st, id)) {
      out.push(bail());
      return out;
    }
    // Restarting the call must not repeat a write the caller can see.
    if (st.kind === "assign" && !own.has(st.localId)) b.unsafe = `assigns ${st.localId}`;
    out.push(st);
  }
  return out;
}

interface Candidate {
  thunk: IrLeanThunk;
  body: IrFunction;
  reads: string[];
}

/** The second body for `thunk`, or why there is none. */
function build(mod: IrModule, thunk: IrLeanThunk, byName: ReadonlyMap<string, IrFunction>): Candidate {
  const fn = byName.get(thunk.fnName);
  const lean = byName.get(thunk.leanName);
  if (fn === undefined || lean === undefined) throw new Refuse("no lean body");
  if (thunk.param !== 0) throw new Refuse("not the first parameter");
  if (lean.returnType.kind !== "dyn") throw new Refuse(`returns ${lean.returnType.kind}`);
  const p = lean.params[0]!;
  const shapeParam = fn.params[0]!;
  if (shapeParam.type.kind !== "record") throw new Refuse("not a record");
  const shapeId = shapeParam.type.shapeId;
  const shape = (mod.records ?? []).find((r) => r.id === shapeId)!;
  const data = new Set(shape.fields.filter((f) => f.type.kind !== "func").map((f) => f.name));
  const members = new Map<string, string>();
  const reads: string[] = [];
  const collect = (n: unknown): void => {
    if (n === null || typeof n !== "object") return;
    const e = n as { kind?: string; key?: { kind?: string; value?: string }; value?: { kind?: string; localId?: string } };
    if (e.kind === "dynKeyGet" && e.value?.kind === "varRef" && e.value.localId === p.localId && e.key?.kind === "strLit") {
      const k = e.key.value!;
      if (data.has(k) && !members.has(k)) {
        members.set(k, `sink.${reads.length}`);
        reads.push(k);
      }
    }
    for (const [key, v] of Object.entries(n as object)) if (key !== "type" && key !== "loc") collect(v);
  };
  collect(lean.body);
  const locals: IrLocal[] = lean.locals.filter((l) => l.id !== p.localId);
  const params = reads.map((k) => ({ localId: members.get(k)!, name: members.get(k)!, type: DYN }));
  for (const q of params) locals.push({ id: q.localId, name: q.name, type: DYN, mutable: false });
  const prologue: IrStmt[] = [];
  for (let i = 1; i < lean.params.length; i++) {
    const q = lean.params[i]!;
    if (lean.locals.some((l) => l.id === q.localId && l.boxed === true)) throw new Refuse("a parameter is captured");
    if (q.type.kind === "dyn") {
      params.push(q);
      continue;
    }
    if (q.type.kind !== "func") throw new Refuse(`parameter of kind ${q.type.kind}`);
    const raw = `sink.p${i}`;
    params.push({ localId: raw, name: raw, type: DYN });
    locals.push({ id: raw, name: raw, type: DYN, mutable: false });
    prologue.push({
      kind: "varDecl",
      localId: q.localId,
      init: { kind: "dynCheck", value: ref(raw, DYN, lean.loc), type: q.type, loc: lean.loc } as IrExpr,
      loc: lean.loc,
    } as IrStmt);
  }
  const captured = new Set((lean.captures ?? []).map((c) => c.localId));
  const own = new Set(locals.filter((l) => l.boxed !== true && !captured.has(l.id)).map((l) => l.id));
  const b: Bail = { used: false, unsafe: null };
  const body = cut(substitute(lean.body, p.localId, members) as IrStmt[], p.localId, own, b);
  if (b.used && b.unsafe !== null) throw new Refuse(b.unsafe);
  return { thunk, reads, body: { ...lean, name: `${thunk.fnName}%sink`, params, locals, body: [...prologue, ...body] } };
}

interface Entry {
  name: string;
  value: IrExpr;
  isClosure: boolean;
}

function literalEntries(e: IrExpr): Entry[] | null {
  if (e.kind !== "dynObjLit" || e.staticCopy === true) return null;
  const seen = new Set<string>();
  const out: Entry[] = [];
  for (const f of e.fields ?? []) {
    let k = f.key as { kind: string; value?: unknown };
    if (k.kind === "dynFrom") k = k.value as { kind: string; value?: unknown };
    if (k.kind !== "strLit" || typeof k.value !== "string") return null;
    if (k.value === "__proto__" || seen.has(k.value)) return null;
    seen.add(k.value);
    const v = f.value as { kind: string; value?: { kind?: string } };
    out.push({ name: k.value, value: f.value, isClosure: v.kind === "dynFrom" && v.value?.kind === "closure" });
  }
  return out;
}

/** The literal satisfies what can be decided about the member check here. */
function fits(c: Candidate, entries: Entry[]): boolean {
  const by = new Map(entries.map((x) => [x.name, x]));
  for (const m of c.thunk.members) {
    const x = by.get(m.name);
    if (x === undefined) {
      if (!(m.mask & PLAIN_ABSENT) || PROTO_NAMES.has(m.name)) return false;
    } else if (x.isClosure && !(m.mask & PLAIN_FUNC)) return false;
  }
  return true;
}

export function sinkLiteralPass(mod: IrModule): void {
  const thunks = mod.leanThunks ?? [];
  if (thunks.length === 0) return;
  const why = process.env["SCRIPTC_SINK_WHY"] !== undefined;
  const count = process.env["SCRIPTC_SINK_COUNT"] !== undefined;
  const byName = new Map(mod.functions.map((f) => [f.name, f]));
  const built = new Map<string, Candidate | null>();
  const candidate = (t: IrLeanThunk): Candidate | null => {
    let c = built.get(t.fnName);
    if (c === undefined) {
      try {
        c = build(mod, t, byName);
      } catch (e) {
        if (!(e instanceof Refuse)) throw e;
        if (why) console.error(`sinklit: ${t.fnName} has no second body: ${e.message}`);
        c = null;
      }
      built.set(t.fnName, c);
    }
    return c;
  };
  const used = new Set<Candidate>();
  let site = 0;
  const rewriteSite = (node: IrExpr & { kind: "dynCall" }, fn: IrFunction): void => {
    if (node.spreads !== undefined || node.args.length === 0) return;
    const lit = node.args[0]!;
    const entries = literalEntries(lit);
    if (entries === null) return;
    const matching: Candidate[] = [];
    for (const t of thunks) {
      const c = candidate(t);
      if (c !== null && node.args.length === byName.get(t.fnName)!.params.length && fits(c, entries)) matching.push(c);
    }
    if (matching.length === 0 || matching.length > 4) return;
    const loc = node.loc;
    const n = site++;
    const stmts: IrStmt[] = [];
    const temp = (suffix: string, type: IrType, init: IrExpr): IrExpr => {
      const id = `sink${n}.${suffix}`;
      fn.locals.push({ id, name: id, type, mutable: true });
      stmts.push({ kind: "varDecl", localId: id, init, loc } as IrStmt);
      return ref(id, type, loc);
    };
    const callee = temp("f", node.callee.type, node.callee);
    const values = entries.map((x, i) => (x.isClosure ? null : temp(`v${i}`, x.value.type, x.value)));
    const rest = node.args.slice(1).map((a, i) => temp(`a${i}`, a.type, a));
    const result = temp("r", DYN, lib("dyn.sinkBail", [], DYN, loc));
    const bailed = (): IrExpr => lib("dyn.sinkBailed", [result], BOOL, loc);
    const set = (value: IrExpr): IrStmt => ({ kind: "assign", localId: (result as { localId: string }).localId, value, loc }) as IrStmt;
    const noted = (what: number, value: IrExpr): IrExpr =>
      count
        ? ({ kind: "seqExpr", stmts: [{ kind: "exprStmt", expr: lib("dyn.sinkNote", [num(what, loc)], { kind: "void" }, loc), loc }], result: value, type: value.type, loc } as unknown as IrExpr)
        : value;
    // A seqExpr holds straight-line statements only: the branches are ternaries.
    const unlessDone = (value: IrExpr): IrStmt => set({ kind: "ternary", cond: bailed(), then: value, else_: result, type: DYN, loc } as IrExpr);
    const by = new Map(entries.map((x, i) => [x.name, i]));
    for (const c of matching) {
      const checks: IrExpr[] = [callee, str(c.thunk.fnName, loc)];
      for (const m of c.thunk.members) {
        const i = by.get(m.name);
        if (i !== undefined && values[i] !== null) checks.push(num(m.mask, loc), values[i]!);
      }
      // A function parameter of the typed callee refuses a non-function, with the
      // thunk's own wording: let the full call say it.
      byName.get(c.thunk.fnName)!.params.forEach((q, j) => {
        if (j > 0 && q.type.kind === "func") checks.push(num(PLAIN_FUNC, loc), rest[j - 1]!);
      });
      const args: IrExpr[] = [callee, str(c.body.name, loc)];
      for (const k of c.reads) {
        const i = by.get(k);
        args.push(i !== undefined && values[i] !== null ? values[i]! : ({ kind: "dynFrom", value: { kind: "unitLit", type: { kind: "undefinedT" }, loc }, type: DYN, loc } as unknown as IrExpr));
      }
      args.push(...rest);
      stmts.push(
        unlessDone({
          kind: "ternary",
          cond: lib("dyn.sinkIs", checks, BOOL, loc),
          then: noted(0, lib("dyn.sinkCall", args, DYN, loc)),
          else_: lib("dyn.sinkBail", [], DYN, loc),
          type: DYN,
          loc,
        } as IrExpr),
      );
      used.add(c);
    }
    const full = {
      ...(lit as object),
      fields: (lit as { fields?: { key: IrExpr; value: IrExpr }[] }).fields?.map((f, i) => ({ key: f.key, value: values[i] ?? f.value })),
    } as unknown as IrExpr;
    stmts.push(unlessDone(noted(1, { ...node, callee, args: [full, ...rest] })));
    const type = node.type;
    for (const k of Object.keys(node)) delete (node as unknown as Record<string, unknown>)[k];
    Object.assign(node, { kind: "seqExpr", stmts, result, type, loc });
    if (why) console.error(`sinklit: site in ${fn.name} takes ${matching.map((c) => `${c.thunk.fnName}(${c.reads.join(",")})`).join(" ")}`);
  };
  const walk = (n: unknown, fn: IrFunction): void => {
    if (n === null || typeof n !== "object") return;
    if (Array.isArray(n)) {
      for (const x of n) walk(x, fn);
      return;
    }
    for (const [k, v] of Object.entries(n as object)) if (k !== "type" && k !== "loc") walk(v, fn);
    const o = n as IrExpr;
    if (o.kind === "dynCall" && o.type.kind === "dyn") rewriteSite(o, fn);
  };
  for (const fn of [...mod.functions]) {
    if (fn.async === true || fn.generator !== undefined) continue;
    walk(fn.body, fn);
  }
  for (const c of used) mod.functions.push(c.body);
}
