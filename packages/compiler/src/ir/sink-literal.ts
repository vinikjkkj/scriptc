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
  typeKey,
} from "./nodes.js";
import { INERT } from "./lean-record-params.js";
import { closureArg, closureFacts, type ClosureArg, type Flat, flatten, sinkCensus } from "./sink-closure.js";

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
  /** With a sunk closure: the first thing on this path that a restart would repeat. */
  ran: string | null;
  strict: boolean;
}

/** Kinds that write nothing and run no code of the program's. */
const PURE = new Set<string>([...INERT, "dynFrom", "dynCheck"]);

/** The first node below `n` that a restart could repeat, or null. */
function effect(n: unknown): string | null {
  if (n === null || typeof n !== "object") return null;
  if (Array.isArray(n)) {
    for (const x of n) {
      const why = effect(x);
      if (why !== null) return why;
    }
    return null;
  }
  const e = n as { kind?: unknown; fn?: unknown };
  if (typeof e.kind === "string" && !PURE.has(e.kind) && !["varDecl", "exprStmt", "return", "if", "block"].includes(e.kind)) {
    return e.kind === "libCall" ? `libCall ${String(e.fn)}` : e.kind;
  }
  for (const [key, v] of Object.entries(n as object)) {
    if (key === "type" || key === "loc") continue;
    const why = effect(v);
    if (why !== null) return why;
  }
  return null;
}

const leaves = (stmts: IrStmt[]): boolean => {
  const last = stmts[stmts.length - 1];
  return last !== undefined && (last.kind === "return" || last.kind === "throw");
};

/** Cut each statement that still needs the parameter down to the sentinel. */
function cut(stmts: IrStmt[], id: string, own: ReadonlySet<string>, b: Bail, sunk: readonly string[]): IrStmt[] {
  const needs = (n: unknown): boolean => mentions(n, id) || sunk.some((q) => mentions(n, q));
  const out: IrStmt[] = [];
  for (const st of stmts) {
    const bail = (): IrStmt => {
      b.used = true;
      if (b.strict && b.ran !== null) b.unsafe = `a bail is reachable after ${b.ran}`;
      return { kind: "return", value: lib("dyn.sinkBail", [], DYN, st.loc), loc: st.loc } as IrStmt;
    };
    if (st.kind === "if") {
      if (needs(st.cond)) {
        out.push(bail());
        return out;
      }
      b.ran ??= effect(st.cond);
      const before = b.ran;
      const then = cut(st.then, id, own, b, sunk);
      const thenRan = leaves(then) ? null : b.ran;
      b.ran = before;
      const else_ = st.else_ === null ? null : cut(st.else_, id, own, b, sunk);
      const elseRan = else_ !== null && leaves(else_) ? null : b.ran;
      b.ran = thenRan ?? elseRan;
      out.push({ ...st, then, else_ });
      continue;
    }
    if (needs(st)) {
      out.push(bail());
      return out;
    }
    // Restarting the call must not repeat a write the caller can see.
    if (st.kind === "assign" && !own.has(st.localId)) b.unsafe = `assigns ${st.localId}`;
    b.ran ??= effect(st);
    out.push(st);
  }
  return out;
}

interface Candidate {
  thunk: IrLeanThunk;
  body: IrFunction;
  reads: string[];
}

/** `q()` for a parameter whose closure is sunk becomes a call of the flat copy. */
function callFlat(node: unknown, q: string, flat: IrFunction, args: IrExpr[]): unknown {
  if (Array.isArray(node)) return node.map((n) => callFlat(n, q, flat, args));
  if (node === null || typeof node !== "object") return node;
  const e = node as { kind?: string; callee?: { kind?: string; localId?: string }; args?: unknown[]; spreads?: unknown; construct?: boolean; type?: IrType; loc?: SrcLoc };
  if ((e.kind === "callValue" || e.kind === "dynCall") && e.callee?.kind === "varRef" && e.callee.localId === q) {
    if (e.args!.length !== 0 || e.spreads !== undefined || e.construct === true) throw new Refuse("the closure is called with arguments or constructed");
    if (typeKey(e.type!) !== typeKey(flat.returnType)) throw new Refuse(`the call answers ${e.type!.kind}, the closure ${flat.returnType.kind}`);
    return { kind: "call", callee: flat.name, args, type: e.type, loc: e.loc };
  }
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(node as object)) out[key] = key === "type" || key === "loc" ? v : callFlat(v, q, flat, args);
  return out;
}

/** The second body for `thunk`, or why there is none. `flats`: the parameters whose closure the site does not make, by position. */
function build(mod: IrModule, thunk: IrLeanThunk, byName: ReadonlyMap<string, IrFunction>, flats: ReadonlyMap<number, Flat>, name: string): Candidate {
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
  const sunk: { q: string; flat: IrFunction; args: IrExpr[] }[] = [];
  for (let i = 1; i < lean.params.length; i++) {
    const q = lean.params[i]!;
    if (lean.locals.some((l) => l.id === q.localId && l.boxed === true)) throw new Refuse("a parameter is captured");
    const flat = flats.get(i);
    if (flat !== undefined) {
      if (q.type.kind !== "dyn" && q.type.kind !== "func") throw new Refuse(`parameter of kind ${q.type.kind}`);
      const args = flat.captures.map((type, k) => {
        const id = `sink.c${i}.${k}`;
        params.push({ localId: id, name: id, type });
        locals.push({ id, name: id, type, mutable: false });
        return ref(id, type, lean.loc);
      });
      sunk.push({ q: q.localId, flat: flat.body, args });
      continue;
    }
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
  const b: Bail = { used: false, unsafe: null, ran: null, strict: sunk.length > 0 };
  let called = substitute(lean.body, p.localId, members) as IrStmt[];
  for (const s of sunk) called = callFlat(called, s.q, s.flat, s.args) as IrStmt[];
  // Any use of a sunk parameter that is left wants the closure as a value.
  const body = cut(called, p.localId, own, b, sunk.map((s) => s.q));
  if (b.used && b.unsafe !== null) throw new Refuse(b.unsafe);
  return { thunk, reads, body: { ...lean, name, params, locals, body: [...prologue, ...body] } };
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
  const byName = new Map(mod.functions.map((f) => [f.name, f]));
  const built = new Map<string, Candidate | string>();
  const flatBodies = new Map<string, IrFunction>();
  const closures = process.env["SCRIPTC_SINKCLOSURE"] !== "off" ? closureFacts(mod) : null;
  /** A candidate, or why there is none. */
  const candidate = (t: IrLeanThunk, flats: ReadonlyMap<number, Flat>): Candidate | string => {
    const key = [t.fnName, ...[...flats].map(([i, f]) => `${i}:${f.body.name}`)].join("|");
    let c = built.get(key);
    if (c === undefined) {
      try {
        c = build(mod, t, byName, flats, flats.size === 0 ? `${t.fnName}%sink` : `${t.fnName}%sink%${built.size}`);
      } catch (e) {
        if (!(e instanceof Refuse)) throw e;
        c = e.message;
      }
      built.set(key, c);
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
    const none = new Map<number, Flat>();
    const matching: { c: Candidate; flats: ReadonlyMap<number, Flat> }[] = [];
    for (const t of thunks) {
      const c = candidate(t, none);
      if (typeof c !== "string" && node.args.length === byName.get(t.fnName)!.params.length && fits(c, entries)) matching.push({ c, flats: none });
    }
    if (matching.length === 0 || matching.length > 4) return;
    // The closures among the other arguments that need not exist on the sunk path.
    const flats = new Map<number, Flat>();
    const args = new Map<number, ClosureArg>();
    if (closures !== null) {
      for (let j = 1; j < node.args.length; j++) {
        const a = closureArg(fn, node.args[j]!);
        if (a === null) continue;
        const flat = typeof a === "string" ? a : flatten(closures, fn, a.closure);
        if (typeof a === "string" || typeof flat === "string") {
          sinkCensus(`declined ${fn.name} arg${j}: ${String(flat)}`);
          continue;
        }
        flats.set(j, flat);
        args.set(j, a);
      }
    }
    const sinking = new Set<number>();
    if (flats.size > 0) {
      for (const m of matching) {
        const c = candidate(m.c.thunk, flats);
        if (typeof c === "string") {
          sinkCensus(`declined ${fn.name} into ${m.c.thunk.fnName}: ${c}`);
          continue;
        }
        sinkCensus(`sunk ${fn.name} into ${m.c.thunk.fnName}`);
        m.c = c;
        m.flats = flats;
        for (const [j, f] of flats) {
          sinking.add(j);
          if (!flatBodies.has(f.body.name)) flatBodies.set(f.body.name, f.body);
        }
      }
      for (const j of sinking) args.get(j)!.materialize();
    }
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
    // A sunk closure is made where it is wanted, never up front.
    const rest = node.args.slice(1).map((a, i) => (sinking.has(i + 1) ? a : temp(`a${i}`, a.type, a)));
    const result = temp("r", DYN, lib("dyn.sinkBail", [], DYN, loc));
    const bailed = (): IrExpr => lib("dyn.sinkBailed", [result], BOOL, loc);
    const set = (value: IrExpr): IrStmt => ({ kind: "assign", localId: (result as { localId: string }).localId, value, loc }) as IrStmt;
    // A seqExpr holds straight-line statements only: the branches are ternaries.
    const unlessDone = (value: IrExpr): IrStmt => set({ kind: "ternary", cond: bailed(), then: value, else_: result, type: DYN, loc } as IrExpr);
    const by = new Map(entries.map((x, i) => [x.name, i]));
    const args0 = (j: number, flat: Flat): IrExpr[] => flat.captures.map((type, k) => ref(args.get(j)!.closure.captures[k]!, type, loc));
    for (const m0 of matching) {
      const c = m0.c;
      const checks: IrExpr[] = [callee, str(c.thunk.fnName, loc)];
      for (const m of c.thunk.members) {
        const i = by.get(m.name);
        if (i !== undefined && values[i] !== null) checks.push(num(m.mask, loc), values[i]!);
      }
      // A function parameter of the typed callee refuses a non-function, with the
      // thunk's own wording: let the full call say it.
      byName.get(c.thunk.fnName)!.params.forEach((q, j) => {
        if (j > 0 && q.type.kind === "func" && !sinking.has(j)) checks.push(num(PLAIN_FUNC, loc), rest[j - 1]!);
      });
      const args: IrExpr[] = [callee, str(c.body.name, loc)];
      for (const k of c.reads) {
        const i = by.get(k);
        args.push(i !== undefined && values[i] !== null ? values[i]! : ({ kind: "dynFrom", value: { kind: "unitLit", type: { kind: "undefinedT" }, loc }, type: DYN, loc } as unknown as IrExpr));
      }
      rest.forEach((value, j) => {
        const flat = m0.flats.get(j + 1);
        if (flat === undefined) args.push(sinking.has(j + 1) ? structuredClone(value) : value);
        else args.push(...args0(j + 1, flat));
      });
      stmts.push(
        unlessDone({
          kind: "ternary",
          cond: lib("dyn.sinkIs", checks, BOOL, loc),
          then: lib("dyn.sinkCall", args, DYN, loc),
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
    stmts.push(unlessDone({ ...node, callee, args: [full, ...rest] }));
    const type = node.type;
    for (const k of Object.keys(node)) delete (node as unknown as Record<string, unknown>)[k];
    Object.assign(node, { kind: "seqExpr", stmts, result, type, loc });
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
  mod.functions.push(...flatBodies.values());
}
