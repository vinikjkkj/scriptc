/* PERIODIC REUSE: a loop that makes the same call again every few turns takes the earlier record.
 *
 *     for (...) out[i] = convert(values[i], setting, hints[i])
 *
 * The shape, with no name in it: a loop whose body only reads values, calls one function and stores the result into an array that the enclosing
 * function created. The array's elements are read by constant property names and never written; a function stored in one is only called with
 * another receiver (`x.f.call(other, ...)`), so neither the record nor the function is ever seen to be shared. On unless SCRIPTC_CALLREUSE=0;
 * =report prints the judgement and rewrites nothing. A library build is left alone.
 *
 * WHAT MAY BE HANDED AGAIN, decided when the program runs: the earlier call ran no unmarked code and wrote nothing older than itself, and the new
 * call has the same primitive bits, the same string contents and the same values of every property the callee reads from an object argument.
 *
 * HOW "wrote nothing" IS KNOWN. A counter, the epoch, never reset. The functions the callee can name (and the loop body itself) are held to a
 * list of operations that write nothing older than the call; in front of every statement with anything else the epoch is bumped. Every other
 * body carries nothing: it is entered through a door that bumps. The doors: a called function value whose own body is not a marked one, typed
 * (cr.door) or dyn (scr_dyn_call); a class instance's emitted accessor or method row. A closure may also run a second body, the lean twin of its
 * function picked by a thunk (ir/lean-record-params.ts): the twin of a marked function is marked too, and an arm that picks any other bumps.
 *
 * WHAT THE PASS ASSUMES AND THE COMPILER DOES NOT CHECK.
 *   - Built-ins are the built-ins. Compiled code calls most of them directly, so a program that replaces one (Buffer.byteLength,
 *     String.prototype.toString, ...) has the replacement ignored, with this pass or without; "the call wrote nothing" rests on that. Whoever
 *     makes a replacement run has to enter it through a door.
 *   - An adapted function is its function. Node has no adapters: a record handed out again holds the adapter the earlier call made, so the two
 *     compare equal, as in Node, where two calls of a build without this pass answer two adapters.
 *   - Compiled JavaScript runs on one thread: the epoch, the ring of closures and the records are plain globals. The runtime starts threads in
 *     scr_pool.c only, whose jobs touch raw memory and nothing counted (scr_runtime.h, "the worker pool"); `new Worker` is refused at compile
 *     time (SC2020) and the engine's Worker throws. Whoever adds a second JavaScript thread makes the pass's state per thread or turns it off.
 *
 * KNOWN LIMIT. A library build is left alone: its host calls exports and callbacks that no door of the pass sees.
 *
 * SCRIPTC_CALLREUSE_AUDIT=1 (debug, never shipped) checks the doors on a running program: every unmarked body counts its entries apart, and a
 * result about to be kept after such an entry that no door saw ends the program with that body's name. =plant leaves the twins unmarked and their
 * arms silent, an escape the audit has to catch. */
import type { IrExpr, IrFunction, IrLocal, IrModule, IrStmt, IrType, SrcLoc } from "./nodes.js";
import { BOOL, DYN, F64, STRING, VOID } from "./nodes.js";

type Node = Record<string, unknown> & { kind?: string; loc?: SrcLoc };

const isNode = (v: unknown): v is Node => v !== null && typeof v === "object" && !Array.isArray(v);
const children = (n: Node): unknown[] => Object.entries(n).filter(([k]) => k !== "type" && k !== "loc").map(([, v]) => v);

const STORES = new Set(["dyn.keySet", "dyn.keySetSloppy", "sym.anySet", "sym.anySetSloppy"]);
const LOOPS = new Set(["for", "forOf", "while", "doWhile"]);

const varOf = (n: unknown): string | null => (isNode(n) && n.kind === "varRef" ? (n["localId"] as string) : null);
const nameOf = (key: unknown): string | null => {
  if (!isNode(key)) return null;
  if (key.kind === "strLit") return key["value"] as string;
  return key.kind === "dynFrom" ? nameOf(key["value"]) : null;
};
const unwrap = (n: unknown): Node | null => {
  if (!isNode(n)) return null;
  return n.kind === "dynFrom" || n.kind === "dynCheck" ? unwrap(n["value"]) : n;
};
const elementOf = (n: unknown, arrays: ReadonlySet<string>): boolean => isNode(n) && ((n.kind === "dynKeyGet" && arrays.has(varOf(n["value"]) ?? "")) || (n.kind === "arrayGet" && arrays.has(varOf(n["arr"]) ?? "")));
const indexOf = (n: Node): unknown => (n.kind === "arrayGet" ? n["index"] : n["key"]);

function each(n: unknown, f: (node: Node) => void): void {
  if (Array.isArray(n)) {
    for (const x of n) each(x, f);
    return;
  }
  if (!isNode(n)) return;
  f(n);
  for (const c of children(n)) each(c, f);
}

/* ── the allow list ────────────────────────────────────────────────────── */

/** Expression and statement kinds that write nothing older than the call and reach user code only through the two doors. */
const PLAIN = new Set([
  // statements
  "varDecl", "exprStmt", "if", "while", "doWhile", "for", "switch", "return", "break", "continue", "block", "throw", "rethrow", "tryCatch", "runtimeFence",
  // reads, literals, pure operators
  "numLit", "strLit", "bigLit", "boolLit", "unitLit", "varRef", "bin", "unary", "toBool", "logical", "strConcat", "strEq", "strCmp", "ternary", "nullish",
  "orDefault", "optChain", "chainRecv", "strIntrinsic", "arrayGet", "recordGet", "recordIsView", "recordKeyGet", "recordKeyPresent", "fieldGet",
  "dynFrom", "dynCheck", "dynKeyGet", "dynHasKey", "dynScalarEq", "dynTest", "unionWrap", "unionNarrow", "unionIsTag", "unionDisc", "unionEq",
  "unionKeyGet", "upcast", "downcast", "instanceOf", "caughtTest", "caughtNarrow", "caughtToDyn", "dynDestrCheck", "seqExpr",
  // allocations
  "arrayLit", "arrayNewLen", "recordLit", "recordView", "dynArrLit", "dynArrNew", "dynObjLit", "dynMapNew", "mapNew", "setNew", "closure",
]);
const LIB = new Set([
  "dyn.add", "dyn.lt", "dyn.gt", "dyn.le", "dyn.ge", "dyn.looseEq", "dyn.looseEqNum", "dyn.toNumber", "dyn.numberOf", "dyn.typeof", "dyn.toString",
  "dyn.toStringCoerce", "dyn.isBuffer", "dyn.hasOwn", "dyn.objectToString", "dyn.unwrapPrim", "dyn.bufferValue",
  "buffer.byteLenStr", "buffer.byteLenDyn", "buffer.isEncodingDyn",
  "big.asUintN", "big.asIntN", "big.cmp", "big.fromF64", "big.fromStr", "big.neg", "big.add", "big.sub", "big.mul", "big.shl", "big.shr", "big.str", "big.toF64",
  // a fresh Buffer made from a value: the source is only read
  "buffer.fromDyn", "buffer.fromDynEnc", "buffer.fromStr",
  // the door before a called function value (throughDoor): it is the judgement, not a write
  "cr.door",
  // the flavour stamp of a bytes value the same expression has just made (lowering's markFlavor): nothing older is written
  "bytes.markBuffer", "bytes.markPlain", "bytes.markDataView",
  // the dyn coercions of BigInt.as*N reach user code as dyn.toNumber does
  "big.asUintNDyn", "big.asIntNDyn",
  "math.floor", "math.min", "math.max", "math.round", "math.abs", "math.ceil", "math.trunc",
  "number.isInteger", "number.isNaN", "number.isSafeInteger", "number.isFinite", "num.fromString", "num.parseInt", "num.isUndef", "num.canon", "num.undef",
  "str.isAbsent", "string.fromCharCode",
  // a builtin constructor read as a value: one immortal function box each, whatever the program does
  "dyn.objectCtor", "dyn.builtinCtor", "sym.isSym", "sym.dynGet", "sym.dynGetOpt", "sym.anyHasOwn",
]);
const ARR_READS = new Set(["length", "hasIndex", "hasSlot", "indexOf", "includes", "slice"]);
const BYTES_READS = new Set(["length", "byteLength", "get", "slice", "subarray", "toString", "readNum", "readNumVar", "equals", "indexOf", "includes", "byteOffset"]);
const COLL_READS = new Set(["get", "has", "size"]);
const INVOKE_READS = new Set(["toString", "has"]);
const LOCAL_WRITES = new Set(["assign", "assignExpr", "incDec"]);
const TEXTABLE = new Set(["f64", "bool", "string", "bigint", "dyn", "undefined", "null"]);

interface Scope {
  fn: IrFunction;
  /** Captured names: a write to one is a write to older state. */
  outer: Set<string>;
  /** The loop body of a site: no calls at all. */
  calls: boolean;
  reach: ReadonlySet<string>;
  ctorThis: string | null;
}

const scopeOf = (mod: IrModule, fn: IrFunction, calls: boolean, reach: ReadonlySet<string>): Scope => {
  let ctorThis: string | null = null;
  if (fn.name.endsWith(".constructor")) {
    const cls = mod.classes?.find((c) => `%${c.name}.constructor` === fn.name);
    if (cls !== undefined && cls.base === undefined && cls.runtime !== true) ctorThis = fn.params[0]?.localId ?? null;
  }
  return { fn, outer: new Set((fn.captures ?? []).map((c) => c.localId)), calls, reach, ctorThis };
};

const freshObject = (n: unknown): boolean => isNode(n) && (n.kind === "dynObjLit" || (n.kind === "libCall" && n["fn"] === "dyn.assign" && freshObject((n["args"] as unknown[])[0])));

/** Why this one node is off the list, or null. Its children are judged separately. */
function offNode(n: Node, s: Scope): string | null {
  const k = n.kind!;
  if (PLAIN.has(k)) return null;
  if (LOCAL_WRITES.has(k)) {
    const id = n["localId"] as string;
    return id.startsWith("%g.") || s.outer.has(id) ? `${k} of older state` : null;
  }
  switch (k) {
    case "toString":
      return TEXTABLE.has((n["operand"] as IrExpr).type.kind) ? null : "toString of an object";
    case "libCall":
      if (n["fn"] === "dyn.assign" && freshObject((n["args"] as unknown[])[0])) return null; // an object spread
      return LIB.has(n["fn"] as string) ? null : `libCall ${n["fn"] as string}`;
    case "arrIntrinsic":
      return ARR_READS.has(n["method"] as string) ? null : `array ${n["method"] as string}`;
    case "bytesIntrinsic":
      return BYTES_READS.has(n["method"] as string) ? null : `bytes ${n["method"] as string}`;
    case "mapIntrinsic":
    case "setIntrinsic":
      return COLL_READS.has(n["method"] as string) ? null : `${k} ${n["method"] as string}`;
    case "fieldSet":
    case "ordNote":
      return s.ctorThis !== null && varOf(n["obj"]) === s.ctorThis ? null : k;
    case "call":
      return s.calls && s.reach.has(n["callee"] as string) ? null : `call ${n["callee"] as string}`;
    case "new":
      return s.calls && s.reach.has(`%${n["className"] as string}.constructor`) ? null : `new ${n["className"] as string}`;
    case "dynCall":
      return s.calls ? null : k;
    case "callValue":
      // a marked function: the value is judged where it is entered (throughDoor)
      return s.calls && n["construct"] !== true ? null : k;
    case "dynInvoke":
      return s.calls && n["methodKey"] === undefined && INVOKE_READS.has(n["method"] as string) ? null : `invoke ${n["method"] as string}`;
    default:
      return k;
  }
}

/** The first thing at or below `n` that is off the list. `skip` is one subtree judged elsewhere. */
function off(n: unknown, s: Scope, skip?: unknown): string | null {
  if (n === skip) return null;
  if (Array.isArray(n)) {
    for (const x of n) {
      const why = off(x, s, skip);
      if (why !== null) return why;
    }
    return null;
  }
  if (!isNode(n)) return null;
  if (typeof n.kind === "string") {
    const why = offNode(n, s);
    if (why !== null) return why;
  }
  for (const c of children(n)) {
    const why = off(c, s, skip);
    if (why !== null) return why;
  }
  return null;
}

/** The statement lists directly under a statement, by key. */
function lists(s: IrStmt): IrStmt[][] {
  switch (s.kind) {
    case "if":
      return s.else_ === null ? [s.then] : [s.then, s.else_];
    case "while":
    case "doWhile":
    case "for":
    case "forOf":
    case "block":
      return [s.body];
    case "switch":
      return s.cases.map((c) => c.body);
    case "tryCatch":
      return [s.tryBody, s.catchBody, s.finallyBody].filter((l): l is IrStmt[] => l !== null);
    default:
      return [];
  }
}

/** The statement without the statement lists under it. */
function own(s: IrStmt): unknown {
  switch (s.kind) {
    case "if":
      return { kind: "if", cond: s.cond };
    case "while":
    case "doWhile":
      return { kind: s.kind, cond: s.cond };
    case "for":
      return { kind: "for", init: s.init, cond: s.cond, update: s.update };
    case "block":
      return null;
    case "switch":
      return { kind: "switch", disc: s.disc, tests: s.cases.map((c) => c.test) };
    case "tryCatch":
      return null;
    default:
      return s;
  }
}

/* ── the functions a callee can name ───────────────────────────────────── */

function reachOf(byName: ReadonlyMap<string, IrFunction>, root: string, into: Set<string>): void {
  const queue = [root];
  into.add(root);
  while (queue.length > 0) {
    const name = queue.pop()!;
    each(byName.get(name)?.body ?? [], (x) => {
      const t = x.kind === "call" ? x["callee"] : x.kind === "closure" ? x["fnName"] : x.kind === "new" ? `%${x["className"] as string}.constructor` : undefined;
      if (typeof t === "string" && byName.has(t) && !into.has(t)) {
        into.add(t);
        queue.push(t);
      }
    });
  }
}

/* ── the array and how it is read ──────────────────────────────────────── */

type Use = "call" | "test" | "other";

/** Why the array held by `root` is not private to `fn` and property-read only; and the property names whose value is used as anything but the
 * receiver of `.call` or a truth test (a function stored under one of those could have its identity observed). */
function arrayUses(fn: IrFunction, root: string): { why: string | null; unsafe: Set<string> } {
  const unsafe = new Set<string>();
  if (root.startsWith("%g.")) return { why: "the array is module state", unsafe };
  if (fn.params.some((p) => p.localId === root)) return { why: "the array is a parameter", unsafe };
  const arrays = new Set([root]);
  const elements = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    each(fn.body, (n) => {
      if (n.kind !== "varDecl" && n.kind !== "assign") return;
      const id = n["localId"] as string;
      const from = n.kind === "varDecl" ? n["init"] : n["value"];
      const into = arrays.has(varOf(from) ?? "") ? arrays : elementOf(from, arrays) ? elements : null;
      if (into === null || into.has(id)) return;
      into.add(id);
      grew = true;
    });
  }
  let why: string | null = null;
  const fail = (s: string): void => void (why ??= s);
  const fresh = (v: unknown): boolean => {
    const u = unwrap(v);
    if (u === null) return v === null;
    if (u.kind === "unitLit" || u.kind === "dynArrNew" || u.kind === "arrayNewLen") return true;
    if ((u.kind === "arrayLit" || u.kind === "dynArrLit") && ((u["elems"] as unknown[] | undefined)?.length ?? 0) === 0) return true;
    return u.kind === "libCall" && (u["args"] as unknown[]).length === 0 && /null|undefined/i.test(u["fn"] as string);
  };
  const read = (name: string | null, use: Use): void => {
    if (name !== null && use === "other") unsafe.add(name);
  };
  const visit = (n: unknown, parent: string, use: Use): void => {
    if (why !== null) return;
    if (Array.isArray(n)) {
      for (const x of n) visit(x, parent, use);
      return;
    }
    if (typeof n === "string") {
      if (arrays.has(n) || elements.has(n)) fail(`named by a ${parent}`);
      return;
    }
    if (!isNode(n)) return;
    const k = n.kind ?? parent;
    if (k === "libCall" && STORES.has(n["fn"] as string)) {
      const args = n["args"] as unknown[];
      if (arrays.has(varOf(args[0]) ?? "")) return visit(args.slice(1), k, "other");
    }
    if (k === "arraySet" && arrays.has(varOf(n["arr"]) ?? "")) return visit([n["index"], n["value"]], k, "other");
    if (k === "dynKeyGet") {
      const inner = n["value"];
      if (elementOf(inner, arrays) && nameOf(n["key"]) !== null) {
        read(nameOf(n["key"]), use);
        return visit(indexOf(inner as Node), k, "other");
      }
      if (elements.has(varOf(inner) ?? "") && nameOf(n["key"]) !== null) return read(nameOf(n["key"]), use);
      if (arrays.has(varOf(inner) ?? "") && nameOf(n["key"]) === "length") return;
      if (elementOf(n, arrays)) return fail(`an element leaves through a ${parent}`);
    }
    if (k === "fieldGet" || k === "recordGet") {
      const obj = n["obj"];
      if (elementOf(obj, arrays)) {
        read(n["field"] as string, use);
        return visit(indexOf(obj as Node), k, "other");
      }
      if (elements.has(varOf(obj) ?? "")) return read(n["field"] as string, use);
    }
    if (k === "arrayGet" && elementOf(n, arrays)) return fail(`an element leaves through a ${parent}`);
    if (k === "arrIntrinsic" && n["method"] === "length" && arrays.has(varOf(n["receiver"] ?? n["arr"]) ?? "")) return;
    if (k === "varDecl" || k === "assign") {
      const id = n["localId"] as string;
      const from = k === "varDecl" ? n["init"] : n["value"];
      if (arrays.has(id)) {
        if (arrays.has(varOf(from) ?? "") || fresh(from)) return;
        return fail(`the array is assigned from ${unwrap(from)?.kind ?? "nothing"}`);
      }
      if (elements.has(id)) {
        if (elementOf(from, arrays)) return visit(indexOf(from as Node), k, "other");
        if (from === null || fresh(from)) return;
        return fail("an element alias is assigned something else");
      }
      return visit(from, k, "other");
    }
    if (k === "varRef") {
      const id = n["localId"] as string;
      if (arrays.has(id)) return fail(`the array leaves through a ${parent}`);
      if (elements.has(id)) return fail(`an element leaves through a ${parent}`);
      return;
    }
    if (k === "dynInvoke" && n["method"] === "call" && n["methodKey"] === undefined) {
      visit(n["recv"], k, "call");
      return visit(n["args"], k, "other");
    }
    if (k === "toBool") return visit(children(n), k, "test");
    if (k === "unary" && n["op"] === "!") return visit(n["operand"], k, "test");
    if (k === "dynFrom" || k === "dynCheck") return visit(n["value"], k, use);
    if (k === "if" || k === "ternary") {
      visit(n["cond"], k, "test");
      return visit(Object.entries(n).filter(([key]) => key !== "cond" && key !== "type" && key !== "loc").map(([, v]) => v), k, "other");
    }
    for (const c of children(n)) visit(c, k, "other");
  };
  visit(fn.body, "body", "other");
  return { why, unsafe };
}

/** How the callee uses a parameter: only tested and read by constant names (those names), or as a value. */
function fieldsOf(callee: IrFunction, id: string): string[] | null {
  const names = new Set<string>();
  let asValue = false;
  const visit = (n: unknown, test: boolean): void => {
    if (asValue) return;
    if (Array.isArray(n)) {
      for (const x of n) visit(x, false);
      return;
    }
    if (typeof n === "string") {
      if (n === id) asValue = true;
      return;
    }
    if (!isNode(n)) return;
    if (n.kind === "dynKeyGet" && varOf(n["value"]) === id && nameOf(n["key"]) !== null) {
      names.add(nameOf(n["key"])!);
      return;
    }
    if (n.kind === "varRef") {
      if (n["localId"] === id && !test) asValue = true;
      return;
    }
    if (n.kind === "toBool") return visit(n["operand"], true);
    // a truth or a nullish test says the same of any two objects; typeof or instanceof would not
    if (n.kind === "dynTest" && ["truthy", "nullish", "null", "undefined"].includes(n["test"] as string)) return visit(n["value"], true);
    if (n.kind === "unary" && n["op"] === "!") return visit(n["operand"], true);
    if (n.kind === "logical" && test) {
      visit(n["left"], true);
      return visit(n["right"], true);
    }
    if (n.kind === "if" || n.kind === "ternary") {
      visit(n["cond"], true);
      for (const [key, v] of Object.entries(n)) if (key !== "cond" && key !== "type" && key !== "loc") visit(v, false);
      return;
    }
    for (const c of children(n)) visit(c, false);
  };
  visit(callee.body, false);
  return asValue || names.size === 0 ? null : [...names].sort();
}

/** The label of a `break` / `continue` in the loop that names a statement outside it, or null. */
function leaves(loop: IrStmt): string | null {
  const inside = new Set<string>();
  const jumps: string[] = [];
  each(loop, (n) => {
    for (const l of (n["labels"] as string[] | undefined) ?? []) inside.add(l);
    if ((n.kind === "break" || n.kind === "continue") && typeof n["label"] === "string") jumps.push(n["label"] as string);
  });
  return jumps.find((l) => !inside.has(l)) ?? null;
}

/* ── the sites ─────────────────────────────────────────────────────────── */

interface Site {
  fn: IrFunction;
  /** The statement list that holds the loop, and the loop. */
  holder: IrStmt[];
  loop: IrStmt;
  /** The statement list that holds the store, and the store. */
  list: IrStmt[];
  store: IrStmt;
  call: Extract<IrExpr, { kind: "call" }>;
  keys: (string[] | null)[];
  unsafe: Set<string>;
  /** Where the loop can also run its hits by one runtime loop (SCRIPTC_CRRUN). */
  run?: RunPlan;
}

const storedValue = (s: IrStmt): { arr: IrExpr; key: IrExpr; value: IrExpr } | null => {
  if (s.kind === "arraySet") return { arr: s.arr, key: s.index, value: s.value };
  if (s.kind === "exprStmt" && s.expr.kind === "libCall" && STORES.has(s.expr.fn)) {
    const a = s.expr.args;
    return { arr: a[0]!, key: a[1]!, value: a[a.length - 1]! };
  }
  return null;
};

const PRIMITIVE_ARG = new Set(["dyn", "f64", "bool", "string"]);

/* THE RUN OF HITS (on by default, SCRIPTC_CRRUN=0 turns it off). Where the qualified store is the whole body of a counted loop, the turns whose call is a
 * hit can be stored by one runtime loop (scr_cr_run), which compares borrowed operands with the entries and leaves, before any effect of the
 * turn, at the first one that is not plainly a hit. The turn it leaves at runs as written.
 *
 * THE RULE. The loop is `for (..; i < bound; i++) dest[i] = f(operands)` and writes nothing else. The bound and each operand are read from a
 * `base` the loop cannot change, which runs nothing and is not, and may not hold, the destination: the loop writes dest, so a read of one of
 * its elements (`dest[40].type`) changes in the middle. An operand is `base`, property names read from it (as plain data, by the runtime), and
 * the element at the counter, in that order. Nothing of the program runs inside the runtime loop: it reads plain data and moves references, and
 * the only reference it drops is a hole or a primitive (else it leaves). So the epoch, the entries and what was read at its entry hold until it
 * leaves. */
export interface RunPlan {
  counter: string;
  /** Each operand of the call: `base`, then the properties `path`, then (element) the element at the counter. */
  ops: { element: boolean; path: string[]; base: IrExpr }[];
  bound: IrExpr;
  /** The bound is `bound.length`, read by the runtime from a plain array. */
  length: boolean;
  dest: IrExpr;
}

const RUN_OPS = 12;
const RUN_NAMES = 24;

/** The locals that may hold what `root` holds: those an assignment of one to the other joins, either way round. */
function holdersOf(fn: IrFunction, root: string): Set<string> {
  const held = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    each(fn.body, (n) => {
      if (n.kind !== "varDecl" && n.kind !== "assign") return;
      const id = n["localId"] as string;
      const from = (unwrap(n.kind === "varDecl" ? n["init"] : n["value"]) as Node | null);
      const other = from !== null && from.kind === "varRef" ? (from["localId"] as string) : null;
      if (other === null || held.has(id) === held.has(other)) return;
      held.add(id).add(other);
      grew = true;
    });
  }
  return held;
}

/** Why an expression cannot be read once for the whole run, or null: it must run nothing, throw nothing and name neither the counter nor
 * anything that may hold the destination. */
function moves(e: unknown, counter: string, dest: ReadonlySet<string>): string | null {
  if (!isNode(e)) return "nothing";
  if (e.kind === "numLit" || e.kind === "strLit" || e.kind === "boolLit" || e.kind === "unitLit") return null;
  if (e.kind === "varRef") {
    const id = e["localId"] as string;
    if (id === counter) return "the counter";
    return dest.has(id) ? "the destination, which the loop writes" : null;
  }
  if (e.kind === "dynFrom") return moves(e["value"], counter, dest);
  if (e.kind === "fieldGet" || e.kind === "recordGet") return moves(e["obj"], counter, dest);
  let named = false;
  each(e, (n) => {
    if (n.kind === "varRef" && dest.has(n["localId"] as string)) named = true;
  });
  return named ? "the destination, which the loop writes" : `a ${e.kind}`;
}

const isCounter = (e: unknown, counter: string): boolean => {
  let v = unwrap(e) as Node | null;
  if (v !== null && v.kind === "toString") v = unwrap(v["operand"]) as Node | null;
  return v !== null && v.kind === "varRef" && v["localId"] === counter;
};

function runPlan(fn: IrFunction, loop: IrStmt, store: IrStmt, call: Extract<IrExpr, { kind: "call" }>, keys: (string[] | null)[]): RunPlan | string {
  if (loop.kind !== "for") return `a ${loop.kind} loop`;
  let body = loop.body;
  while (body.length === 1 && body[0]!.kind === "block") body = body[0]!.body;
  if (body.length !== 1 || body[0] !== store) return "the store is not the whole body";
  const update = loop.update as unknown as Node | null;
  if (update === null || loop.cond === null) return "no step or no condition";
  let counter: string | null = null;
  const step = update.kind === "exprStmt" ? (update["expr"] as Node) : update;
  if (step.kind === "incDec" && step["op"] === "+") counter = step["localId"] as string;
  else if (step.kind === "assign") {
    const v = unwrap(step["value"]) as Node | null;
    const one = v === null ? null : (unwrap(v["right"]) as Node | null);
    if (v !== null && v.kind === "bin" && v["op"] === "+" && varOf(v["left"]) === step["localId"] && one !== null && one.kind === "numLit" && one["value"] === 1) counter = step["localId"] as string;
  }
  if (counter === null) return "the step does not add one to a counter";
  const local = fn.locals.find((l) => l.id === counter);
  if (local === undefined || local.boxed === true || local.type.kind !== "f64") return "the counter is not a number local of its own";
  const cond = loop.cond as unknown as Node;
  const sides = cond.kind === "bin" && cond["op"] === "<" ? [cond["left"], cond["right"]] : cond.kind === "libCall" && cond["fn"] === "dyn.lt" ? (cond["args"] as unknown[]) : null;
  if (sides === null || !isCounter(sides[0], counter)) return "the condition is not `counter < bound`";
  let bound = sides[1] as Node;
  let length = false;
  const read = unwrap(bound) as Node | null;
  if (read !== null && read.kind === "dynKeyGet" && nameOf(read["key"]) === "length") {
    bound = read["value"] as Node;
    length = true;
  }
  const v = storedValue(store)!;
  if (store.kind !== "exprStmt") return "the array is typed";
  const root = v.arr.type.kind === "dyn" ? varOf(unwrap(v.arr)) : null;
  if (root === null) return "the array is not an untyped local";
  if (!isCounter(v.key, counter)) return "the store is not at the counter";
  const dest = holdersOf(fn, root);
  const held = moves(bound, counter, dest);
  if (held !== null) return `the bound reads ${held}`;
  if (call.args.length > RUN_OPS) return "the key is too wide";
  let names = 0;
  const ops: RunPlan["ops"] = [];
  for (let i = 0; i < call.args.length; i++) {
    let at = unwrap(call.args[i]!) as Node | null;
    let element = false;
    const path: string[] = [];
    if (at !== null && at.kind === "dynKeyGet" && isCounter(at["key"], counter)) {
      element = true;
      at = unwrap(at["value"]);
    }
    while (at !== null && at.kind === "dynKeyGet" && nameOf(at["key"]) !== null) {
      path.unshift(nameOf(at["key"])!);
      at = unwrap(at["value"]);
    }
    const why = at === null ? "nothing" : moves(at, counter, dest);
    if (why !== null) return `operand ${i} reads ${why}`;
    const base = at as unknown as IrExpr;
    if ((element || path.length > 0) && base.type.kind !== "dyn") return `operand ${i} is read from a ${base.type.kind}`;
    names += path.length + (keys[i]?.length ?? 0);
    ops.push({ element, path, base });
  }
  if (names > RUN_NAMES) return "the key is too wide";
  return { counter, ops, bound: bound as unknown as IrExpr, length, dest: v.arr };
}

/** Before a turn of a loop that has a cache: the runtime takes the hits from the counter on, and the turn it stops at runs as written. */
function runBefore(site: Site, plan: RunPlan, cache: IrExpr, cached: IrExpr, local: (name: string, type: IrType) => IrLocal): void {
  const loc = site.store.loc;
  const loop = site.loop as Extract<IrStmt, { kind: "for" }>;
  const copy = <T>(v: T): T =>
    (Array.isArray(v) ? v.map(copy) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "type" || k === "loc" ? x : copy(x)])) : v) as T;
  const boxed = (e: IrExpr): IrExpr => (e.type.kind === "dyn" ? copy(e) : ({ kind: "dynFrom", value: copy(e), type: DYN, loc } as IrExpr));
  const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc }) as IrExpr;
  const at: IrExpr = { kind: "varRef", localId: plan.counter, type: F64, loc } as IrExpr;
  const next = local("next", F64);
  const ref: IrExpr = { kind: "varRef", localId: next.id, type: F64, loc } as IrExpr;
  const take: IrStmt[] = [];
  plan.ops.forEach((op, i) => {
    const fields = site.keys[i]!;
    // 1: the key holds values read from it; 2: it is the element of that base at the counter; the rest counts the path, named first
    take.push(call("cr.runop", [copy(cache), boxed(op.base), num((fields === null ? 0 : 1) + (op.element ? 2 : 0) + 4 * op.path.length)], VOID, loc));
    for (const f of [...op.path, ...(fields ?? [])]) take.push(call("cr.runfield", [copy(cache), { kind: "strLit", value: f, type: STRING, loc } as IrExpr], VOID, loc));
  });
  take.push({ kind: "varDecl", localId: next.id, init: lib("cr.run", [copy(cache), copy(at), boxed(plan.bound), num(plan.length ? 1 : 0), boxed(plan.dest)], F64, loc), loc });
  // only a run that advanced asks the condition again: it saw a plain bound there
  const past: IrExpr = { kind: "unary", op: "!", operand: copy(loop.cond!), type: BOOL, loc } as unknown as IrExpr;
  take.push({
    kind: "if",
    cond: { kind: "bin", op: ">", left: ref, right: copy(at), type: BOOL, loc } as IrExpr,
    then: [
      { kind: "assign", localId: plan.counter, value: copy(ref), loc } as IrStmt,
      { kind: "if", cond: past, then: [{ kind: "break", loc } as IrStmt], else_: null, loc },
    ],
    else_: null,
    loc,
  });
  const ready: IrExpr = { kind: "bin", op: ">", left: lib("cr.runready", [copy(cache)], F64, loc), right: num(0), type: BOOL, loc } as IrExpr;
  loop.body.unshift({ kind: "if", cond: copy(cached), then: [{ kind: "if", cond: ready, then: take, else_: null, loc }], else_: null, loc });
}

/** Reads that no call can change: literals, operators, and locals of this frame that no closure shares. */
function steady(e: unknown, boxed: ReadonlySet<string>): boolean {
  let ok = true;
  each(e, (n) => {
    if (n.kind === undefined) return;
    if (n.kind === "varRef") {
      const id = n["localId"] as string;
      if (id.startsWith("%g.") || boxed.has(id)) ok = false;
    } else if (!["numLit", "strLit", "bin", "unary", "dynFrom", "dynCheck", "toString", "strConcat"].includes(n.kind)) ok = false;
  });
  return ok;
}

function findSites(mod: IrModule, report: string[]): Site[] {
  const byName = new Map(mod.functions.map((f) => [f.name, f]));
  const sites: Site[] = [];
  for (const fn of mod.functions) {
    const walk = (list: IrStmt[]): void => {
      for (const s of list) {
        if (LOOPS.has(s.kind)) judge(list, s);
        for (const l of lists(s)) walk(l);
      }
    };
    const judge = (holder: IrStmt[], loop: IrStmt): void => {
      // the stores of a call in this loop's own body, not in a loop under it
      const found: { list: IrStmt[]; store: IrStmt }[] = [];
      const collect = (list: IrStmt[]): void => {
        for (const s of list) {
          const v = storedValue(s);
          if (v !== null && (v.value.kind === "call" || ["call", "callValue", "dynCall"].includes(unwrap(v.value)?.kind ?? ""))) found.push({ list, store: s });
          if (!LOOPS.has(s.kind)) for (const l of lists(s)) collect(l);
        }
      };
      collect(lists(loop)[0]!);
      for (const { list, store } of found) {
        const v = storedValue(store)!;
        const loc = store.loc as SrcLoc & { file?: string; start?: number };
        const callee = v.value.kind === "call" ? v.value.callee : "(not a direct call)";
        const where = `${loc?.file ?? "?"}@${loc?.start ?? "?"} in ${fn.name} -> ${callee}`;
        const miss = (why: string): void => void report.push(`CALLREUSE miss ${where}: ${why}`);
        if (found.length > 1) return miss("the loop stores more than one call");
        if (v.value.kind !== "call") return miss("not a direct call");
        const call = v.value;
        const target = byName.get(call.callee);
        if (target === undefined || target.async === true || (target as { generator?: unknown }).generator !== undefined) return miss("the callee has no plain body");
        if (target.returnType.kind !== "dyn" || call.type.kind !== "dyn") return miss(`the result is a ${call.type.kind}`);
        if (call.args.length !== target.params.length) return miss("argument count");
        const boxed = new Set(fn.locals.filter((l) => l.boxed === true).map((l) => l.id));
        const root = varOf(v.arr);
        if (root === null) return miss(`the array is a ${unwrap(v.arr)?.kind ?? "?"}, not a local`);
        if (!steady([v.arr, v.key], boxed)) return miss("the store's target can change during the call");
        let real = root;
        each(fn.body, (x) => {
          if ((x.kind === "varDecl" || x.kind === "assign") && x["localId"] === root) real = varOf(x.kind === "varDecl" ? x["init"] : x["value"]) ?? real;
        });
        const uses = arrayUses(fn, real);
        if (uses.why !== null) return miss(uses.why);
        const keys: (string[] | null)[] = [];
        for (let i = 0; i < call.args.length; i++) {
          const t = call.args[i]!.type.kind;
          const fields = fieldsOf(target, target.params[i]!.localId);
          if (fields !== null ? t !== "dyn" : !PRIMITIVE_ARG.has(t)) return miss(`argument ${i} is a ${t}`);
          keys.push(fields);
        }
        const body = scopeOf(mod, fn, false, new Set());
        const why = off(own(loop), body) ?? off(lists(loop)[0]!, body, store) ?? off([v.arr, v.key, call.args], body);
        if (why !== null) return miss(`the loop also does ${why}`);
        // a function the callee reaches may read a variable that closures or modules share: the loop must write none
        let shared: string | null = null;
        each(loop, (n) => {
          const id = n["localId"] as string;
          if (LOCAL_WRITES.has(n.kind ?? "") && (id.startsWith("%g.") || boxed.has(id))) shared ??= id;
        });
        if (shared !== null) return miss(`the loop writes the shared variable ${shared}`);
        // the loop goes inside a try / finally that shuts the door, and no jump may cross a finally
        const away = leaves(loop);
        if (away !== null) return miss(`the loop jumps out to the label ${away}`);
        const site: Site = { fn, holder, loop, list, store, call, keys, unsafe: uses.unsafe };
        sites.push(site);
        const key = keys.map((f) => (f === null ? "value" : `fields(${f.join(",")})`)).join(",");
        report.push(`CALLREUSE qualifies ${where} key=[${key}] read=[${[...uses.unsafe].sort().join(",")}]`);
        if (process.env["SCRIPTC_CRRUN"] !== "0") {
          const plan = runPlan(fn, loop, store, call, keys);
          if (typeof plan === "string") report.push(`CALLREUSE run miss ${where}: ${plan}`);
          else {
            site.run = plan;
            report.push(`CALLREUSE run qualifies ${where}`);
          }
        }
      }
    };
    walk(fn.body);
  }
  return sites;
}

/* ── the marks ─────────────────────────────────────────────────────────── */

/** A call of a function value names no body: the runtime bumps the epoch there when the value's body is not a marked one. */
function throughDoor(st: unknown): void {
  each(st, (x) => {
    if (x.kind !== "callValue" || x["construct"] === true) return;
    const callee = x["callee"] as IrExpr;
    x["callee"] = lib("cr.door", [callee], callee.type, callee.loc);
  });
}

function mark(mod: IrModule, fn: IrFunction, reach: ReadonlySet<string>, ops: Map<string, number>): void {
  const s = scopeOf(mod, fn, true, reach);
  const walk = (list: IrStmt[], marked: boolean): void => {
    for (let i = 0; i < list.length; i++) {
      const st = list[i]!;
      throughDoor(own(st));
      let here = marked;
      if (!here) {
        const why = off(own(st), s);
        if (why !== null) {
          ops.set(why, (ops.get(why) ?? 0) + 1);
          list.splice(i, 0, call("cr.mark", [], VOID, st.loc));
          i++;
          here = true;
        }
      }
      for (const l of lists(st)) walk(l, here);
      marked = here;
    }
  };
  walk(fn.body, false);
}

/** A body whose second run is the first one's equal: it writes no capture, and every capture is a value. */
function pureBody(byName: ReadonlyMap<string, IrFunction>, fn: IrFunction): { dynmask: number } | null {
  const caps = fn.captures ?? [];
  if (caps.length > 48) return null;
  let dynmask = 0;
  for (let i = 0; i < caps.length; i++) {
    const t = caps[i]!.type.kind;
    if (t === "dyn") dynmask += 2 ** i;
    else if (!["f64", "bool", "string", "bigint"].includes(t)) return null;
  }
  const names = new Set(caps.map((c) => c.localId));
  const seen = new Set<string>();
  const writes = (f: IrFunction): boolean => {
    if (seen.has(f.name)) return false;
    seen.add(f.name);
    let bad = false;
    each(f.body, (x) => {
      if (x.kind === "selfRef") bad = true;
      if (LOCAL_WRITES.has(x.kind ?? "") && names.has(x["localId"] as string)) bad = true;
      if (x.kind === "closure") {
        const inner = byName.get(x["fnName"] as string);
        if (inner !== undefined && writes(inner)) bad = true;
      }
    });
    return bad;
  };
  return writes(fn) ? null : { dynmask };
}

/* ── the rewrite ───────────────────────────────────────────────────────── */

function call(fn: string, args: IrExpr[], type: IrType, loc: SrcLoc): IrStmt {
  return { kind: "exprStmt", expr: lib(fn, args, type, loc), loc };
}
const lib = (fn: string, args: IrExpr[], type: IrType, loc: SrcLoc): IrExpr => ({ kind: "libCall", fn, args, type, loc }) as IrExpr;

/** A cache is made only for an entry of the loop that makes more calls than this: a window of eight cannot repay a shorter one, and in the
 * server measured no entry of fewer than nine calls ever handed a result out. SCRIPTC_CALLREUSE_MIN overrides it (debug). */
const SHORT_ENTRY = 8;

function rewrite(site: Site, id: number, short: number, verify: boolean): void {
  const { fn, store } = site;
  const loc = store.loc;
  const local = (name: string, type: IrType): IrLocal => {
    const l: IrLocal = { id: `%cr${id}.${name}`, name: `cr${id}_${name}`, type, mutable: true };
    fn.locals.push(l);
    return l;
  };
  const ref = (l: IrLocal): IrExpr => ({ kind: "varRef", localId: l.id, type: l.type, loc }) as IrExpr;
  const decl = (l: IrLocal, init: IrExpr | null): IrStmt => ({ kind: "varDecl", localId: l.id, init, loc });
  const boxedDyn = (e: IrExpr): IrExpr => (e.type.kind === "dyn" ? e : ({ kind: "dynFrom", value: e, type: DYN, loc } as IrExpr));
  const text = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc }) as IrExpr;

  const cache = local("cache", DYN);
  const index = local("at", F64);
  const was = local("watch", F64);
  // The door stands open for the whole loop: a getter met by a read of the body is user code too.
  const result = local("result", DYN);
  const args = site.call.args.map((a, i) => local(`arg${i}`, a.type));
  const width = site.keys.reduce((n, f) => n + (f === null ? 1 : 1 + f.length), 0);

  // the calls this entry of the loop has made: until it has made more than `short` there is no cache, no key and no store
  const turn = local("turn", F64);
  const before: IrStmt[] = args.map((l, i) => decl(l, site.call.args[i]!));
  // asked before anything of the key is built: a loop in a pause costs this question and the branch, then makes the plain call
  const on = local("on", F64);
  const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc }) as IrExpr;
  const looking: IrExpr = { kind: "bin", op: ">", left: ref(on), right: num(0), type: BOOL, loc } as IrExpr;
  const cached: IrExpr = { kind: "bin", op: ">", left: ref(turn), right: num(short), type: BOOL, loc } as IrExpr;
  before.push({ kind: "assign", localId: turn.id, value: { kind: "bin", op: "+", left: ref(turn), right: num(1), type: F64, loc } as IrExpr, loc });
  const first: IrExpr = { kind: "bin", op: "===", left: ref(turn), right: num(short + 1), type: BOOL, loc } as IrExpr;
  before.push({ kind: "if", cond: first, then: [{ kind: "assign", localId: cache.id, value: lib("cr.new", [num(width)], DYN, loc), loc }], else_: null, loc });
  before.push(decl(on, num(0)), decl(index, num(-1)));
  before.push({ kind: "if", cond: cached, then: [{ kind: "assign", localId: on.id, value: lib("cr.on", [ref(cache)], F64, loc), loc }], else_: null, loc });
  const key: IrStmt[] = [call("cr.begin", [ref(cache)], VOID, loc)];
  site.keys.forEach((fields, i) => {
    if (fields === null) key.push(call("cr.arg", [ref(cache), boxedDyn(ref(args[i]!))], VOID, loc));
    else {
      key.push(call("cr.obj", [ref(cache), ref(args[i]!)], VOID, loc));
      for (const f of fields) key.push(call("cr.field", [ref(cache), ref(args[i]!), text(f)], VOID, loc));
    }
  });
  key.push({ kind: "assign", localId: index.id, value: lib("cr.find", [ref(cache)], F64, loc), loc });
  before.push({ kind: "if", cond: looking, then: key, else_: null, loc });
  before.push(decl(result, null));

  const storing = (value: IrExpr): IrStmt => {
    if (store.kind === "arraySet") return { ...store, value };
    const s = store as Extract<IrStmt, { kind: "exprStmt" }>;
    const e = s.expr as Extract<IrExpr, { kind: "libCall" }>;
    return { ...s, expr: { ...e, args: [...e.args.slice(0, -1), value] } };
  };
  const found: IrStmt[] = [storing(lib("cr.hit", [ref(cache), ref(index)], DYN, loc))];
  // under the audit the call is made all the same, and its result compared with the one handed out (scr_cr_check)
  if (verify) found.unshift({ kind: "assign", localId: result.id, value: { ...site.call, args: args.map(ref) }, loc }, call("cr.check", [ref(cache), ref(index), ref(result), text(site.call.callee)], VOID, loc));
  const unsafe = `\u0001${[...site.unsafe].sort().join("\u0001")}\u0001`;
  const missed: IrStmt[] = [
    { kind: "assign", localId: result.id, value: { ...site.call, args: args.map(ref) }, loc },
    { kind: "if", cond: looking, then: [call("cr.store", [ref(cache), ref(result), text(unsafe)], VOID, loc)], else_: null, loc },
    storing(ref(result)),
  ];
  const hit: IrExpr = { kind: "bin", op: ">=", left: ref(index), right: { kind: "numLit", value: 0, type: F64, loc }, type: BOOL, loc } as IrExpr;
  const at = site.list.indexOf(store);
  site.list.splice(at, 1, ...before, { kind: "if", cond: hit, then: found, else_: missed, loc });
  const where = site.holder.indexOf(site.loop);
  const watched: IrStmt = { kind: "tryCatch", tryBody: [site.loop], catchBody: null, catchLocalId: null, finallyBody: [call("cr.leave", [ref(was)], VOID, loc)], loc };
  const ended: IrStmt = { kind: "if", cond: cached, then: [call("cr.end", [ref(cache)], VOID, loc)], else_: null, loc };
  site.holder.splice(where, 1, decl(cache, null), decl(turn, num(0)), decl(was, lib("cr.enter", [], F64, loc)), watched, ended);
  if (site.run !== undefined) runBefore(site, site.run, ref(cache), cached, local);
}

/** The pass. Returns what it saw and did, one line each (printed under SCRIPTC_CALLREUSE=report). */
export function callReusePass(mod: IrModule): string[] {
  const report: string[] = [];
  const mode = process.env["SCRIPTC_CALLREUSE"];
  if (mode === "0") return report;
  // a library is entered by its host, which no door of the pass sees
  if (mod.lib !== undefined) return ["CALLREUSE off: a library build"];
  // An embedded npm graph runs code this pass does not see. An engine linked for eval bumps each time it runs code (scr_cr_engine_enter).
  if (mod.embedded !== undefined) return ["CALLREUSE off: the program embeds modules for the engine"];
  const sites = findSites(mod, report);
  const byName = new Map(mod.functions.map((f) => [f.name, f]));
  const audit = process.env["SCRIPTC_CALLREUSE_AUDIT"];
  const reach = new Set<string>();
  for (const site of sites) reachOf(byName, site.call.callee, reach);
  // the twin a thunk may run for the closure of a reached function is reached as well
  const twins = mod.leanThunks ?? [];
  if (audit !== "plant") {
    for (let grew = true; grew; ) {
      grew = false;
      for (const t of twins) {
        if (!reach.has(t.fnName) || reach.has(t.leanName)) continue;
        reachOf(byName, t.leanName, reach);
        grew = true;
      }
    }
  }
  // a direct call from the reach stays in the reach: an unmarked body entered that way would be an error of the judge
  for (const name of reach) {
    each(byName.get(name)!.body, (x) => {
      if (x.kind === "call" && byName.has(x["callee"] as string) && !reach.has(x["callee"] as string)) throw new Error(`call reuse: ${name} calls ${x["callee"] as string}, outside the reach`);
    });
  }
  const outside = mod.functions.filter((f) => !reach.has(f.name));
  const unmarkedTwins = audit === "plant" ? [] : twins.filter((t) => !reach.has(t.leanName)).map((t) => t.leanName);
  // the summary is printed for none too: the harness fails a program that is known to have a site and reports zero
  report.push(`CALLREUSE summary sites=${sites.length} reached=${reach.size} outside=${outside.length} unmarkedTwins=${unmarkedTwins.length}`);
  if (mode === "report" || sites.length === 0) return report;
  const fns: NonNullable<IrModule["callReuse"]>["fns"] = [];
  const closures = new Set<string>();
  for (const name of reach) each(byName.get(name)!.body, (x) => void (x.kind === "closure" && closures.add(x["fnName"] as string)));
  for (const name of [...reach].sort()) {
    const f = byName.get(name)!;
    if (!closures.has(name) || f.async === true || (f as { generator?: unknown }).generator !== undefined) continue;
    const pure = pureBody(byName, f);
    fns.push({ name, flags: pure === null ? 1 : 3, dynmask: pure?.dynmask ?? 0 });
  }
  // an adapter over an older function counts as that function (scr_callreuse.c), reached or not
  const adapters = new Set<string>();
  for (const f of mod.functions) each(f.body, (x) => void (x.kind === "closure" && /^%fn\.adapt\..*\.impl$/.test(x["fnName"] as string) && adapters.add(x["fnName"] as string)));
  for (const name of [...adapters].sort()) {
    const row = fns.find((r) => r.name === name);
    if (row !== undefined) row.flags |= 4;
    else fns.push({ name, flags: 4, dynmask: 0 });
  }
  for (const name of reach) mark(mod, byName.get(name)!, reach, new Map());
  if (audit === "1" || audit === "entry" || audit === "plant") {
    for (const fn of outside) {
      const loc = fn.body[0]?.loc ?? sites[0]!.store.loc;
      fn.body.unshift(call("cr.audit", [{ kind: "strLit", value: fn.name, type: STRING, loc } as IrExpr], VOID, loc));
    }
  }
  const short = Number(process.env["SCRIPTC_CALLREUSE_MIN"] ?? SHORT_ENTRY);
  sites.forEach((site, i) => rewrite(site, i, short, audit === "1" || audit === "entry"));
  mod.callReuse = { fns, unmarkedTwins, audit: audit === "plant" ? 2 : audit === "entry" ? 3 : audit === "1" ? 1 : 0 };
  return report;
}
