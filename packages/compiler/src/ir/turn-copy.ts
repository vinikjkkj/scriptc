/* ONE POINTER A TURN: a loop whose turn is determined by the element it reads copies the bytes of an earlier turn over the same object.
 *
 *     for (...) { const e = all[i]; d.writeInt8(e.type); if (!e.isNull) e.writer.call(d, e.value, e.byteLength) }
 *
 * A turn is its element when the body reads only A[i] and constants, and its only effects are bytes appended to one receiver d by accepted
 * writers (ir/byte-copy.ts). Then `A[i] === A[i-P]` implies the same bytes, with no property of the element read. The index is used only to
 * read the element; a branch on a local the loop never assigns is allowed unread when that local is false, and turns the window off when true.
 * What the program decides at run time (scr_tc_find / scr_tc_keep): the element is a plain object and what the body reads from it are own data
 * members holding primitives or members no one has, every writer the turn ran was vouched for, and any turn for which that is not so empties the window.
 *
 * On wherever the byte copy is (it finds the writers), for a loop the byte copy's entry test finds long enough; SCRIPTC_TURNCOPY=0 turns it
 * off. =audit runs every body and compares it with the copy, =plant is audit with one byte of every record planted, =report prints the judgement. */
import { PURE, lists, siteCall, summarize, type Node, type Summary, type Walk } from "./byte-copy.js";
import type { IrExpr, IrFunction, IrLocal, IrModule, IrStmt, IrType, SrcLoc } from "./nodes.js";
import { BOOL, DYN, F64, STRING, VOID } from "./nodes.js";

const isNode = (v: unknown): v is Node => v !== null && typeof v === "object" && !Array.isArray(v);
const bare = (e: unknown): unknown => (isNode(e) && (e.kind === "dynFrom" || e.kind === "dynCheck") ? bare(e["value"]) : e);
const varOf = (e: unknown): string | null => {
  const v = bare(e);
  return isNode(v) && v.kind === "varRef" ? (v["localId"] as string) : null;
};

/** Kinds that compute from their operands. The operands are constants and members of the element, held to primitives when the program runs. */
const COMPUTES = new Set(["bin", "unary", "logical", "ternary", "toBool", "dynFrom", "dynCheck", "dynTest", "dynScalarEq"]);
const CONSTANTS = new Set(["numLit", "strLit", "boolLit", "unitLit", "bigLit"]);

export interface Turn {
  fn: IrFunction;
  holder: IrStmt[];
  loop: Extract<IrStmt, { kind: "for" }>;
  array: IrExpr;
  index: IrExpr;
  receiver: IrExpr;
  /** The locals a skipped branch tests: the window is used only while all are false. */
  guards: IrExpr[];
  /** Untyped locals the condition compares: the window is used only while each holds a number. */
  numbers: IrExpr[];
  reads: string;
  /** The writer site of the body, by its place in the site list, or -1. */
  site: number;
  siteStmt: IrStmt | null;
}

interface Judge {
  elem: string;
  index: string;
  receiver: string | null;
  receiverExpr: IrExpr | null;
  reads: Set<string>;
  writers: Set<string>;
  guards: IrExpr[];
  site: number;
  writes: number;
}

const nameOf = (key: unknown): string | null => {
  const k = bare(key);
  return isNode(k) && k.kind === "strLit" ? (k["value"] as string) : null;
};

/** Why `e` is not a function of constants and the element, or null. */
function valueWhy(j: Judge, e: unknown): string | null {
  if (!isNode(e)) return "an operand is not an expression";
  if (CONSTANTS.has(e.kind!)) return null;
  if (e.kind === "dynKeyGet") {
    const name = nameOf(e["key"]);
    if (varOf(e["value"]) !== j.elem || name === null || name.includes(",") || name.startsWith("*")) return "it reads something other than a member of the element";
    j.reads.add(name);
    return null;
  }
  if (e.kind === "libCall") {
    if (!PURE.has(e["fn"] as string)) return `it calls ${e["fn"] as string}`;
  } else if (!COMPUTES.has(e.kind!)) return `it reads by ${e.kind}`;
  for (const [k, c] of Object.entries(e)) {
    if (k === "type" || k === "loc") continue;
    for (const x of Array.isArray(c) ? c : [c]) {
      if (!isNode(x)) continue;
      const why = valueWhy(j, x);
      if (why !== null) return why;
    }
  }
  return null;
}

function receiverWhy(j: Judge, e: unknown): string | null {
  const id = varOf(e);
  if (id === null || id === j.elem || id === j.index || id.startsWith("%g.")) return "the receiver is not a local";
  if (j.receiver !== null && j.receiver !== id) return "two receivers";
  j.receiver = id;
  let v = e as Node;
  while (v.kind === "dynFrom" || v.kind === "dynCheck") v = v["value"] as Node;
  j.receiverExpr = v as unknown as IrExpr;
  return null;
}

function stmtWhy(w: Walk, shape: NonNullable<Summary["shape"]>, sites: IrStmt[], j: Judge, st: IrStmt): string | null {
  const s = st as unknown as Node;
  if (st.kind === "block") return listWhy(w, shape, sites, j, st.body);
  if (st.kind === "if") {
    const flag = bare(s["cond"]) as Node;
    const tested = flag.kind === "toBool" ? bare(flag["operand"]) : flag.kind === "dynTest" && flag["test"] === "truthy" && flag["negated"] === undefined ? bare(flag["value"]) : flag;
    const id = varOf(tested);
    if (id !== null && id !== j.elem && id !== j.index && !id.startsWith("%g.") && st.else_ === null) {
      j.guards.push(s["cond"] as IrExpr);
      return null;
    }
    return valueWhy(j, s["cond"]) ?? listWhy(w, shape, sites, j, st.then) ?? (st.else_ === null ? null : listWhy(w, shape, sites, j, st.else_));
  }
  if (st.kind !== "exprStmt") return `a statement ${st.kind}`;
  const site = sites.indexOf(st);
  if (site >= 0) {
    if (j.site >= 0) return "two writer sites";
    j.site = site;
    j.writes++;
    const call = siteCall(st)!;
    const recv = call["recv"] as Node;
    const name = nameOf(recv["key"]);
    if (varOf(recv["value"]) !== j.elem || name === null || name.includes(",")) return "the writer is not a member of the element";
    j.writers.add(name);
    const args = call["args"] as unknown[];
    for (const a of args.slice(1)) {
      const why = valueWhy(j, a);
      if (why !== null) return why;
    }
    return receiverWhy(j, args[0]);
  }
  const e = s["expr"] as Node;
  if (e.kind === "libCall" && e["fn"] === "cr.mark") return null;
  if (e.kind !== "call") return `it does ${e.kind}`;
  const callee = e["callee"] as string;
  const target = w.byName.get(callee);
  if (target === undefined) return `it calls ${callee}`;
  const got = summarize(w, callee, target.params[0]?.localId ?? null);
  if (typeof got === "string") return `${callee}: ${got}`;
  if (got.shape === null || got.shape.cls !== shape.cls || got.shape.buf !== shape.buf || got.shape.pos !== shape.pos) return `${callee} writes through another shape`;
  if (got.limited !== null || got.own !== null) return `${callee} may write short or looks a method up by name`;
  j.writes++;
  const args = e["args"] as unknown[];
  for (const a of args.slice(1)) {
    const why = valueWhy(j, a);
    if (why !== null) return why;
  }
  return receiverWhy(j, args[0]);
}

function listWhy(w: Walk, shape: NonNullable<Summary["shape"]>, sites: IrStmt[], j: Judge, body: IrStmt[]): string | null {
  for (const st of body) {
    const why = stmtWhy(w, shape, sites, j, st);
    if (why !== null) return why;
  }
  return null;
}

/** The condition and the step run between two turns: they may move the index and nothing else. They compare, add and read the array's length;
 * an untyped local among the operands must hold a number when the program runs (`numbers`), so no comparison can call into an object. */
function stepWhy(loop: Extract<IrStmt, { kind: "for" }>, index: string, array: string, numbers: Map<string, IrExpr>): string | null {
  let why: string | null = null;
  const visit = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(visit);
    if (!isNode(n)) return;
    const k = n.kind;
    if (k === "dynKeyGet" && varOf(n["value"]) === array && nameOf(n["key"]) === "length") return;
    if (k === "incDec" || k === "assign" || k === "assignExpr") {
      if (n["localId"] !== index) why ??= "the step writes more than the index";
    } else if (k === "varRef") {
      const id = n["localId"] as string;
      if (id === array) why ??= "the step reads the array as a value";
      else if (id !== index && (n as unknown as IrExpr).type.kind === "dyn") numbers.set(id, n as unknown as IrExpr);
    } else if (k === "libCall") {
      if (!PURE.has(n["fn"] as string)) why ??= `the step calls ${n["fn"] as string}`;
    } else if (k !== undefined && !CONSTANTS.has(k) && !COMPUTES.has(k) && k !== "toString" && k !== "exprStmt") why ??= `the step does ${k}`;
    for (const [key, c] of Object.entries(n)) if (key !== "type" && key !== "loc") visit(c);
  };
  visit(loop.cond);
  visit(loop.update);
  return why;
}

export function turnCopyJudge(w: Walk, shape: NonNullable<Summary["shape"]>, sites: IrStmt[], report: string[]): Turn[] {
  const mode = process.env["SCRIPTC_TURNCOPY"] ?? "1";
  if (mode !== "1" && mode !== "audit" && mode !== "plant" && mode !== "report") return [];
  const turns: Turn[] = [];
  for (const fn of w.mod.functions) {
    if (fn.async === true || (fn as { generator?: unknown }).generator !== undefined) continue;
    const boxed = new Set(fn.locals.filter((l) => l.boxed === true).map((l) => l.id));
    const judge = (holder: IrStmt[], loop: Extract<IrStmt, { kind: "for" }>): void => {
      const first = loop.body[0] as unknown as Node | undefined;
      // only a loop that holds a writer site is worth a line when it is not even the shape
      const skip = (why: string): void => {
        if (sites.some((s) => loop.body.includes(s) || loop.body.some((b) => lists(b).some((l) => l.includes(s))))) report.push(`TURNCOPY skipped ${fn.name}: ${why}`);
      };
      if (first === undefined || first.kind !== "varDecl") return skip(`the body starts with ${String(first?.kind)}`);
      const get = bare(first["init"]) as Node | null;
      if (!isNode(get) || get.kind !== "dynKeyGet") return skip(`the element is read by ${String(get?.kind)}`);
      const array = get["value"] as IrExpr;
      const arrayId = varOf(array);
      // the key of all[i] is the number i made a property key
      let index = bare(get["key"]) as Node;
      if (index.kind === "toString") index = bare(index["operand"]) as Node;
      const indexId = varOf(index);
      if (arrayId === null || indexId === null || arrayId.startsWith("%g.") || indexId.startsWith("%g.")) return skip(`the array is ${String((bare(array) as Node).kind)} ${String(arrayId)}, the index ${String(index.kind)} ${String(indexId)}`);
      const j: Judge = { elem: first["localId"] as string, index: indexId, receiver: null, receiverExpr: null, reads: new Set(), writers: new Set(), guards: [], site: -1, writes: 0 };
      const at = (loop.loc as { start?: number }).start ?? "?";
      const numbers = new Map<string, IrExpr>();
      let why = listWhy(w, shape, sites, j, loop.body.slice(1)) ?? stepWhy(loop, indexId, arrayId, numbers);
      if (why === null && (j.writes === 0 || j.receiver === null)) why = "it writes nothing";
      if (why === null && (j.receiver === arrayId || [j.elem, indexId, arrayId, j.receiver!].some((id) => boxed.has(id)))) why = "a local of the turn is shared";
      if (why === null && (index as unknown as IrExpr).type.kind !== "f64") why = `the index is a ${(index as unknown as IrExpr).type.kind}`;
      const recv = j.receiverExpr;
      if (why === null && !(recv!.type.kind === "dyn" || (recv!.type.kind === "object" && recv!.type.className === shape.cls))) why = `the receiver is a ${recv!.type.kind}`;
      if (why !== null) return void report.push(`TURNCOPY refused ${fn.name}@${at}: ${why}`);
      const reads = [...j.reads].filter((n) => !j.writers.has(n)).sort().concat([...j.writers].sort().map((n) => `*${n}`));
      report.push(`TURNCOPY qualifies ${fn.name}@${at} read=[${reads.join(",")}] guards=${j.guards.length} site=${j.site}`);
      turns.push({ fn, holder, loop, array, index: index as unknown as IrExpr, receiver: recv!, guards: j.guards, numbers: [...numbers.values()], reads: reads.join(","), site: j.site, siteStmt: j.site < 0 ? null : sites[j.site]! });
    };
    const walk = (list: IrStmt[]): void => {
      for (const s of list) {
        if (s.kind === "for") judge(list, s);
        else if (s.kind === "forOf" || s.kind === "while") report.push(`TURNCOPY skipped ${fn.name}: a ${s.kind} loop`);
        for (const l of lists(s)) walk(l);
      }
    };
    walk(fn.body);
  }
  report.push(`TURNCOPY summary loops=${turns.length}`);
  return mode === "report" ? [] : turns;
}

const lib = (fn: string, args: IrExpr[], type: IrType, loc: SrcLoc): IrExpr => ({ kind: "libCall", fn, args, type, loc }) as IrExpr;

/** Wraps each body: `at = find(...); if (at < 0) { body; keep(...) } else d.pos = at`. After the writer sites are rewritten. */
export function turnCopyRewrite(mod: IrModule, shape: NonNullable<Summary["shape"]>, turns: Turn[], min: number): void {
  const mode = process.env["SCRIPTC_TURNCOPY"];
  const cls = (mod.classes ?? []).find((c) => c.name === shape.cls)!;
  const fieldType = (name: string): IrType => cls.fields.find((f) => f.name === name)!.type;
  const objType = { kind: "object", className: shape.cls } as IrType;
  turns.forEach((t, id) => {
    const loc = t.loop.loc;
    const local = (name: string, type: IrType): IrLocal => {
      const l: IrLocal = { id: `%tc${id}.${name}`, name: `tc${id}_${name}`, type, mutable: true };
      t.fn.locals.push(l);
      return l;
    };
    const ref = (l: IrLocal): IrExpr => ({ kind: "varRef", localId: l.id, type: l.type, loc }) as IrExpr;
    const decl = (l: IrLocal, init: IrExpr | null): IrStmt => ({ kind: "varDecl", localId: l.id, init, loc });
    const boxed = (e: IrExpr): IrExpr => (e.type.kind === "dyn" ? e : ({ kind: "dynFrom", value: e, type: DYN, loc } as IrExpr));
    const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc }) as IrExpr;
    const win = local("window", DYN);
    const at = local("at", F64);
    const dynamic = t.receiver.type.kind === "dyn";
    const obj = dynamic ? local("obj", objType) : null;
    const isClass = (): IrExpr => ({ kind: "dynTest", test: "class", className: shape.cls, value: t.receiver, type: BOOL, loc }) as unknown as IrExpr;
    const receiver = (): IrExpr => (obj === null ? t.receiver : ref(obj));
    const narrow = (): IrStmt[] => (obj === null ? [] : [{ kind: "assign", localId: obj.id, value: { kind: "dynCheck", value: t.receiver, type: objType, loc } as IrExpr, loc }]);
    const field = (name: string): IrExpr => ({ kind: "fieldGet", obj: receiver(), className: shape.cls, field: name, type: fieldType(name), loc }) as IrExpr;
    // the window of the writer site in this body (ir/byte-copy.ts names it by the site), or undefined
    const values = (): IrExpr =>
      t.site < 0
        ? boxed({ kind: "unitLit", unit: "undefined", type: { kind: "undefinedT" }, loc } as unknown as IrExpr)
        : ({ kind: "varRef", localId: `%bc${t.site}.window`, type: DYN, loc } as IrExpr);
    const hit: IrExpr = { kind: "bin", op: ">=", left: ref(at), right: num(0), type: BOOL, loc } as IrExpr;
    const moved: IrExpr = fieldType(shape.pos).kind === "dyn" ? boxed(ref(at)) : ref(at);

    const tell = (fn: "tc.site" | "tc.flush"): IrStmt => ({ kind: "exprStmt", expr: lib(fn, [ref(win)], VOID, loc), loc });
    // while every skipped branch is skipped (and the receiver is of the class): look, then record. A turn that is not looked at, or not
    // recorded, may do anything: it empties the window
    const guarded = (then: IrStmt[]): IrStmt[] => {
      let out = then;
      for (const n of t.numbers) out = [{ kind: "if", cond: { kind: "dynTest", test: "number", value: n, type: BOOL, loc } as unknown as IrExpr, then: out, else_: [tell("tc.flush")], loc }];
      if (dynamic) out = [{ kind: "if", cond: isClass(), then: [...narrow(), ...out], else_: [tell("tc.flush")], loc }];
      for (const g of t.guards) {
        // g is the branch's own test, a bool already
        out = [{ kind: "if", cond: { kind: "unary", op: "!", operand: g, type: BOOL, loc } as unknown as IrExpr, then: out, else_: [tell("tc.flush")], loc }];
      }
      return out;
    };
    const find: IrStmt = { kind: "assign", localId: at.id, value: lib("tc.find", [ref(win), values(), boxed(t.array), t.index, boxed(field(shape.buf)), boxed(field(shape.pos)), { kind: "strLit", value: t.reads, type: STRING, loc } as IrExpr], F64, loc), loc };
    const keep: IrStmt = {
      kind: "exprStmt",
      expr: lib("tc.keep", [ref(win), values(), boxed(field(shape.buf)), boxed(field(shape.pos)), { kind: "strLit", value: t.reads, type: STRING, loc } as IrExpr], VOID, loc),
      loc,
    };
    // say that the writer site is reached, on every way to it: a turn that reaches it is recorded only if a values window accepted the writer
    if (t.siteStmt !== null) {
      // by now ir/byte-copy.ts has put the site's statement under its own `if`, as the else arm
      const holds = (s: IrStmt): boolean => s === t.siteStmt || (s.kind === "if" && s.else_?.[0] === t.siteStmt);
      const mark = (list: IrStmt[]): boolean => {
        const i = list.findIndex(holds);
        if (i < 0) return list.some((s) => lists(s).some(mark));
        list.splice(i, 0, tell("tc.site"));
        return true;
      };
      if (!mark(t.loop.body)) throw new Error("turn copy: the writer site is not in its loop");
    }
    const body = t.loop.body.splice(0, t.loop.body.length);
    t.loop.body.push(
      ...(obj === null ? [] : [decl(obj, null)]),
      decl(at, num(-1)),
      ...guarded([find]),
      { kind: "if", cond: hit, then: [...narrow(), { kind: "fieldSet", obj: receiver(), className: shape.cls, field: shape.pos, value: moved, loc } as unknown as IrStmt], else_: [...body, ...guarded([keep])], loc },
    );
    t.holder.splice(t.holder.indexOf(t.loop), 0, decl(win, lib("tc.new", [num(mode === "audit" ? 1 : mode === "plant" ? 2 : 0), boxed({ ...t.array }), num(min)], DYN, loc)));
  });
}
