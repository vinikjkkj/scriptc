/* ONE ADDITION A TURN: a loop whose whole effect is `acc = acc + X`, X a function of the element it reads, adds what an earlier turn over the
 * same object added without reading the object again.
 *
 *     for (...) { if (!all[i].isNull) total += all[i].length }
 *
 * The body reads A[i] (or `const e = A[i]`), members of it and constants; it calls nothing, writes nothing but the one addition and never
 * leaves the turn. A record per element object says whether the turn adds and what: "does not add" is not adding zero (-0 + 0 is 0). The
 * replay is the same one addition of the same number, so it is bit for bit what the body does, NaN and -0 included.
 * What the program decides at run time (scr_ts_find / scr_ts_keep, scr_bytecopy.c): the element is a plain object whose members read are own data
 * holding primitives, or members no one has; the addend is a number; an untyped accumulator holds a number. Anything else runs as written.
 *
 * OFF unless SCRIPTC_TURNSUM=1. =audit runs every body and compares what it adds with the record, =plant is audit with every record planted,
 * =report prints the judgement and rewrites nothing. */
import { PURE, lists, type Node } from "./byte-copy.js";
import { stepWhy } from "./turn-copy.js";
import type { IrExpr, IrFunction, IrLocal, IrModule, IrStmt, IrType, SrcLoc } from "./nodes.js";
import { BOOL, DYN, F64, STRING, VOID } from "./nodes.js";

/* The fewest elements the array must hold at the loop's entry, as for the byte copy. */
const MIN_TURNS = 64;

const isNode = (v: unknown): v is Node => v !== null && typeof v === "object" && !Array.isArray(v);
const bare = (e: unknown): unknown => (isNode(e) && (e.kind === "dynFrom" || e.kind === "dynCheck") ? bare(e["value"]) : e);
const varOf = (e: unknown): string | null => {
  const v = bare(e);
  return isNode(v) && v.kind === "varRef" ? (v["localId"] as string) : null;
};

const COMPUTES = new Set(["bin", "unary", "logical", "ternary", "toBool", "dynFrom", "dynCheck", "dynTest", "dynScalarEq"]);
const CONSTANTS = new Set(["numLit", "strLit", "boolLit", "unitLit", "bigLit"]);

/** `A[i]`: the two locals it names and the index as the loop has it. */
function element(e: unknown): { array: IrExpr; arrayId: string; index: IrExpr; indexId: string } | null {
  const get = bare(e);
  if (!isNode(get) || get.kind !== "dynKeyGet") return null;
  let index = bare(get["key"]);
  if (isNode(index) && index.kind === "toString") index = bare(index["operand"]);
  const arrayId = varOf(get["value"]);
  const indexId = varOf(index);
  if (arrayId === null || indexId === null) return null;
  return { array: bare(get["value"]) as unknown as IrExpr, arrayId, index: index as unknown as IrExpr, indexId };
}

interface Judge {
  /** `const e = A[i]`, where the body has it. */
  elem: string | null;
  arrayId: string;
  indexId: string;
  acc: string;
  reads: Set<string>;
}

/** Why `e` is not a function of constants and the element, or null. */
function valueWhy(j: Judge, e: unknown): string | null {
  if (!isNode(e)) return "an operand is not an expression";
  if (CONSTANTS.has(e.kind!)) return null;
  if (e.kind === "dynKeyGet") {
    const of = element(e["value"]);
    const key = bare(e["key"]);
    const isElem = (j.elem !== null && varOf(e["value"]) === j.elem) || (of !== null && of.arrayId === j.arrayId && of.indexId === j.indexId);
    if (!isElem || !isNode(key) || key.kind !== "strLit") return "it reads something other than a member of the element";
    const name = key["value"] as string;
    if (name.includes(",") || name.startsWith("*")) return "a member name the runtime cannot be told";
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

/** The addition `acc + X` under the conversions around it, and the name of the field that holds X. */
function addition(value: unknown, acc: string): { add: Node; at: "right" | 1; addend: IrExpr } | null {
  const v = bare(value);
  if (!isNode(v)) return null;
  if (v.kind === "bin" && v["op"] === "+" && varOf(v["left"]) === acc) return { add: v, at: "right", addend: v["right"] as IrExpr };
  if (v.kind === "libCall" && v["fn"] === "dyn.add") {
    const args = v["args"] as IrExpr[];
    if (varOf(args[0]) === acc) return { add: v, at: 1, addend: args[1]! };
  }
  return null;
}

type Assign = Extract<IrStmt, { kind: "assign" }>;

export interface Sum {
  fn: IrFunction;
  holder: IrStmt[];
  loop: Extract<IrStmt, { kind: "for" }>;
  array: IrExpr;
  index: IrExpr;
  /** The accumulator. */
  acc: IrLocal;
  /** The one assignment, and the list that holds it. */
  list: IrStmt[];
  stmt: Assign;
  numbers: IrExpr[];
  reads: string;
}

function judge(fn: IrFunction, holder: IrStmt[], loop: Extract<IrStmt, { kind: "for" }>, report: string[]): Sum | null {
  const assigns: { list: IrStmt[]; stmt: Assign }[] = [];
  const find = (list: IrStmt[]): void => {
    for (const s of list) {
      if (s.kind === "assign") assigns.push({ list, stmt: s });
      for (const l of lists(s)) find(l);
    }
  };
  find(loop.body);
  // only a loop with one assignment that adds to its own local is worth a line
  if (assigns.length !== 1) return null;
  const { list, stmt } = assigns[0]!;
  const accId = (stmt as unknown as Node)["localId"] as string;
  const add = addition((stmt as unknown as Node)["value"], accId);
  if (add === null) return null;
  const at = (loop.loc as { start?: number }).start ?? "?";
  const refuse = (why: string): null => {
    report.push(`TURNSUM refused ${fn.name}@${at}: ${why}`);
    return null;
  };

  // the array and the index: of the first element read the body makes
  let found: ReturnType<typeof element> = null;
  const first = (n: unknown): void => {
    if (found !== null) return;
    if (Array.isArray(n)) return n.forEach(first);
    if (!isNode(n)) return;
    found = element(n);
    if (found !== null) return;
    for (const [k, c] of Object.entries(n)) if (k !== "type" && k !== "loc") first(c);
  };
  first(loop.body);
  const got = found as ReturnType<typeof element>;
  if (got === null) return refuse("it reads no element by a local index");
  const head = loop.body[0] as unknown as Node | undefined;
  const elem = head?.kind === "varDecl" && element(head["init"]) !== null ? (head["localId"] as string) : null;
  const j: Judge = { elem, arrayId: got.arrayId, indexId: got.indexId, acc: accId, reads: new Set() };
  const stmtWhy = (st: IrStmt, top: number): string | null => {
    const s = st as unknown as Node;
    if (st === (stmt as IrStmt)) return valueWhy(j, add.addend);
    if (st.kind === "block") return listWhy(st.body);
    if (st.kind === "if") return valueWhy(j, s["cond"]) ?? listWhy(st.then) ?? (st.else_ === null ? null : listWhy(st.else_));
    if (st.kind === "varDecl" && top === 0 && s["localId"] === elem) {
      const of = element(s["init"])!;
      return of.arrayId === got.arrayId && of.indexId === got.indexId ? null : "two elements";
    }
    return `a statement ${st.kind}`;
  };
  const listWhy = (body: IrStmt[]): string | null => {
    for (const st of body) {
      const why = stmtWhy(st, -1);
      if (why !== null) return why;
    }
    return null;
  };
  let why: string | null = null;
  for (let i = 0; i < loop.body.length && why === null; i++) why = stmtWhy(loop.body[i]!, i);
  const numbers = new Map<string, IrExpr>();
  why ??= stepWhy(loop, got.indexId, got.arrayId, numbers);
  if (why !== null) return refuse(why);
  const ids = [accId, got.arrayId, got.indexId, ...(elem === null ? [] : [elem])];
  const boxed = new Set(fn.locals.filter((l) => l.boxed === true).map((l) => l.id));
  if (new Set(ids).size !== ids.length || ids.some((id) => boxed.has(id) || id.startsWith("%g."))) return refuse("a local of the turn is shared");
  const acc = fn.locals.find((l) => l.id === accId) ?? fn.params.find((p) => p.localId === accId);
  const accType = (acc as { type?: IrType } | undefined)?.type;
  if (accType === undefined || (accType.kind !== "f64" && accType.kind !== "dyn")) return refuse(`the accumulator is a ${String(accType?.kind)}`);
  if (got.index.type.kind !== "f64") return refuse(`the index is a ${got.index.type.kind}`);
  if (got.array.type.kind !== "dyn") return refuse(`the array is a ${got.array.type.kind}`);
  const reads = [...j.reads].sort().join(",");
  report.push(`TURNSUM qualifies ${fn.name}@${at} acc=${accType.kind} read=[${reads}]`);
  return { fn, holder, loop, array: got.array, index: got.index, acc: { id: accId, name: accId, type: accType, mutable: true } as IrLocal, list, stmt, numbers: [...numbers.values()], reads };
}

const lib = (fn: string, args: IrExpr[], type: IrType, loc: SrcLoc): IrExpr => ({ kind: "libCall", fn, args, type, loc }) as IrExpr;

/* `code = find(...); if (code > 0) { if (code > 1) acc = acc + addend() } else { body; keep(added, value) }` */
function rewrite(t: Sum, id: number, mode: number, min: number): void {
  const loc = t.loop.loc;
  const local = (name: string, type: IrType): IrLocal => {
    const l: IrLocal = { id: `%ts${id}.${name}`, name: `ts${id}_${name}`, type, mutable: true };
    t.fn.locals.push(l);
    return l;
  };
  const ref = (l: IrLocal): IrExpr => ({ kind: "varRef", localId: l.id, type: l.type, loc }) as IrExpr;
  const decl = (l: IrLocal, init: IrExpr | null): IrStmt => ({ kind: "varDecl", localId: l.id, init, loc });
  const set = (l: IrLocal, value: IrExpr): IrStmt => ({ kind: "assign", localId: l.id, value, loc }) as IrStmt;
  const boxed = (e: IrExpr): IrExpr => (e.type.kind === "dyn" ? e : ({ kind: "dynFrom", value: e, type: DYN, loc } as IrExpr));
  const undef = (): IrExpr => boxed({ kind: "unitLit", unit: "undefined", type: { kind: "undefinedT" }, loc } as unknown as IrExpr);
  const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc }) as IrExpr;
  const over = (value: number, l: IrLocal): IrExpr => ({ kind: "bin", op: ">", left: ref(l), right: num(value), type: BOOL, loc }) as IrExpr;

  const win = local("window", DYN);
  const code = local("code", F64);
  const added = local("added", F64);
  const value = local("value", DYN);
  const add = addition((t.stmt as unknown as Node)["value"], t.acc.id)!;
  const x = local("x", add.addend.type);

  // the addend is computed first and kept: reading it calls nothing and does not read the accumulator
  if (add.at === "right") add.add["right"] = ref(x);
  else (add.add["args"] as IrExpr[])[1] = ref(x);
  t.list.splice(t.list.indexOf(t.stmt), 1, decl(x, add.addend), set(added, num(1)), set(value, boxed(ref(x))), t.stmt);

  const flush: IrStmt = { kind: "exprStmt", expr: lib("tsum.flush", [ref(win)], VOID, loc), loc };
  let find: IrStmt[] = [set(code, lib("tsum.find", [ref(win), t.array, t.index, { kind: "strLit", value: t.reads, type: STRING, loc } as IrExpr], F64, loc))];
  // an operand of the condition, or the accumulator, that is not a number may run code of the program when it is compared or added
  const numbers = t.acc.type.kind === "dyn" ? [...t.numbers, ref(t.acc)] : t.numbers;
  for (const n of numbers) find = [{ kind: "if", cond: { kind: "dynTest", test: "number", value: n, type: BOOL, loc } as unknown as IrExpr, then: find, else_: [flush], loc }];

  const addend = lib("tsum.addend", [ref(win)], F64, loc);
  const before: IrExpr = t.acc.type.kind === "dyn" ? ({ kind: "dynCheck", value: ref(t.acc), type: F64, loc } as IrExpr) : ref(t.acc);
  const sum: IrExpr = { kind: "bin", op: "+", left: before, right: addend, type: F64, loc } as IrExpr;
  const replay = set(t.acc, t.acc.type.kind === "dyn" ? boxed(sum) : sum);
  const keep: IrStmt = { kind: "exprStmt", expr: lib("tsum.keep", [ref(win), ref(added), ref(value)], VOID, loc), loc };

  const body = t.loop.body.splice(0, t.loop.body.length);
  t.loop.body.push(
    decl(code, num(0)),
    ...find,
    { kind: "if", cond: over(0, code), then: [{ kind: "if", cond: over(1, code), then: [replay], else_: null, loc }], else_: [decl(added, num(0)), decl(value, undef()), ...body, keep], loc },
  );
  t.holder.splice(t.holder.indexOf(t.loop), 0, decl(win, lib("tsum.new", [num(mode), boxed({ ...t.array }), num(min)], DYN, loc)));
}

/** The pass. Returns what it saw and did, one line each (printed under SCRIPTC_TURNSUM=report). */
export function turnSumPass(mod: IrModule): string[] {
  const report: string[] = [];
  const mode = process.env["SCRIPTC_TURNSUM"] ?? "0";
  if (mode !== "1" && mode !== "audit" && mode !== "plant" && mode !== "report") return report;
  if (mod.lib !== undefined || mod.embedded !== undefined) return ["TURNSUM off: a library build or embedded modules"];
  const sums: Sum[] = [];
  for (const fn of mod.functions) {
    if (fn.async === true || (fn as { generator?: unknown }).generator !== undefined) continue;
    const walk = (list: IrStmt[]): void => {
      for (const s of list) {
        if (s.kind === "for") {
          const got = judge(fn, list, s, report);
          if (got !== null) sums.push(got);
        }
        for (const l of lists(s)) walk(l);
      }
    };
    walk(fn.body);
  }
  report.push(`TURNSUM summary loops=${sums.length}`);
  if (mode === "report" || sums.length === 0) return report;
  const min = Number(process.env["SCRIPTC_BYTECOPY_MIN"] ?? MIN_TURNS);
  sums.forEach((t, id) => rewrite(t, id, mode === "audit" ? 1 : mode === "plant" ? 2 : 0, min));
  mod.turnSum = true;
  return report;
}
