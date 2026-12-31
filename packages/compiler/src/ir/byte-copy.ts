/* BYTE COPY OF A PERIOD: a loop that writes the same value again with the same writer appends the bytes it wrote before.
 *
 *     for (...) { const e = all[i]; if (!e.isNull) e.writer.call(d, e.value, e.byteLength) }
 *
 * The shape, with no name in it: `E.f.call(D, E.a[, E.b])` with its result discarded, inside a loop, D a local. The call is made unless the
 * runtime's window (scr_bytecopy.c) holds a turn of an ACCEPTED writer with the same captured values and the same primitive operands.
 *
 * AN ACCEPTED WRITER is a closure body whose only effects are bytes appended at a position of its receiver: every store of the receiver's buffer
 * field is at the position field and the position advances by the store's width before anything else is stored; the stores are the fixed list
 * below; the methods it calls are methods of the same class, held to the same rule; it reads its parameters, its captures (by value) and
 * constants, and no other field. So the bytes are a function of the writer, its captures and its operands.
 *
 * WHAT MAIN IGNORES, AND THIS PASS THEREFORE DOES NOT CHECK: a method replaced on the class's prototype, an own method put on a typed
 * instance (both over a call a writer makes statically) and a method replaced on Buffer.prototype change nothing compiled code does today, so
 * a copy prints what the call prints. Whoever makes any of them take effect must close it here too, with a check at each turn.
 *
 * On wherever the call reuse is on, and off in a library build like it. SCRIPTC_BYTECOPY=0 turns it off, =1 also copies with the reuse off,
 * =audit makes every call and compares it with the copy, =plant is audit with one wrong byte planted, =report prints the judgement and
 * rewrites nothing.
 *
 * Only a long loop is worth it: a window is made at the entry of a loop whose plain array holds at least MIN_TURNS, and every other entry runs
 * the statement as written. The number comes from a count on the zapo server (2026-12-31): a statement that receives has some 22 turns and
 * almost no copy, one that sends has hundreds and nearly all of them. */
import type { IrExpr, IrFunction, IrLocal, IrModule, IrStmt, IrType, SrcLoc } from "./nodes.js";
import { BOOL, DYN, F64, VOID } from "./nodes.js";
import { turnCopyJudge, turnCopyRewrite } from "./turn-copy.js";

export type Node = Record<string, unknown> & { kind?: string; loc?: SrcLoc };

const isNode = (v: unknown): v is Node => v !== null && typeof v === "object" && !Array.isArray(v);
const children = (n: Node): unknown[] => Object.entries(n).filter(([k]) => k !== "type" && k !== "loc").map(([, v]) => v);

/** Buffer stores by name: the bytes each writes, or the argument that says how many. `limited`: it may write fewer than that. */
const STORES: Record<string, { width: number | { arg: number }; args: number; limited?: true }> = {
  writeUInt8: { width: 1, args: 2 },
  writeInt8: { width: 1, args: 2 },
  writeUInt16LE: { width: 2, args: 2 },
  writeUInt16BE: { width: 2, args: 2 },
  writeInt16LE: { width: 2, args: 2 },
  writeUInt32LE: { width: 4, args: 2 },
  writeUInt32BE: { width: 4, args: 2 },
  writeInt32LE: { width: 4, args: 2 },
  writeFloatLE: { width: 4, args: 2 },
  writeDoubleLE: { width: 8, args: 2 },
  writeBigUInt64LE: { width: 8, args: 2 },
  writeBigInt64LE: { width: 8, args: 2 },
  writeUIntLE: { width: { arg: 2 }, args: 3 },
  writeIntLE: { width: { arg: 2 }, args: 3 },
  utf8Write: { width: { arg: 2 }, args: 3, limited: true },
};

/** Calls that only compute. Their operands come from parameters and captures, which the runtime holds to primitives. */
export const PURE = new Set(["dyn.toNumber", "dyn.numberOf", "dyn.add", "buffer.byteLenDyn", "dyn.lt", "dyn.gt", "dyn.le", "dyn.ge", "math.floor", "math.trunc"]);
const PURE_KINDS = new Set(["numLit", "strLit", "boolLit", "unitLit", "bigLit", "bin", "unary", "logical", "ternary", "toBool", "dynFrom", "dynCheck", "dynTest", "dynScalarEq"]);

export interface Summary {
  /** The receiver's class, its buffer field and its position field; null = the body writes nothing through them. */
  shape: { cls: string; buf: string; pos: string } | null;
  /** A store that may write fewer bytes than asked: the operands (parameters past the receiver) that are its string and its width. */
  limited: { str: number; len: number } | null;
  /** A method looked up on the receiver when the program runs. */
  own: string | null;
}

export interface Walk {
  mod: IrModule;
  byName: ReadonlyMap<string, IrFunction>;
  memo: Map<string, Summary | string>;
}

const varOf = (n: unknown): string | null => (isNode(n) && n.kind === "varRef" ? (n["localId"] as string) : null);

/** `this`: the receiver parameter, the narrowing a detached body puts around it, or the dynamic `this` of a plain function. */
function isThis(e: unknown, self: string | null): boolean {
  if (!isNode(e)) return false;
  if (e.kind === "varRef") return e["localId"] === self;
  if (e.kind === "libCall") return e["fn"] === "dyn.this" || e["fn"] === "dyn.thisSloppy";
  if (e.kind === "dynCheck" || e.kind === "dynFrom") return isThis(e["value"], self);
  if (e.kind === "ternary") {
    const c = e["cond"];
    return isNode(c) && c.kind === "dynTest" && c["test"] === "class" && isThis(c["value"], self) && isThis(e["then"], self);
  }
  return false;
}

const fieldOfThis = (e: unknown, self: string | null): { cls: string; field: string } | null =>
  isNode(e) && e.kind === "fieldGet" && isThis(e["obj"], self) ? { cls: e["className"] as string, field: e["field"] as string } : null;

/** The bodies of the method `name` of a class: the declared one or its specializations, and the ones a method value runs. */
function bodiesOf(w: Walk, cls: string, name: string): string[] {
  const own = [`%${cls}.${name}`, `%unbound.${cls}.${name}`];
  return [...w.byName.keys()].filter((k) => own.some((o) => k === o || (k.startsWith(`${o}%`) && !k.slice(o.length + 1).includes("."))));
}

/** Why the body of `fnName` is no accepted writer, or what it writes. `self` = its receiver parameter. */
export function summarize(w: Walk, fnName: string, self: string | null): Summary | string {
  const key = `${fnName}\u0001${self ?? ""}`;
  const had = w.memo.get(key);
  if (had !== undefined) return had;
  w.memo.set(key, "it is recursive");
  const r = judge(w, fnName, self);
  w.memo.set(key, r);
  return r;
}

function judge(w: Walk, fnName: string, self: string | null): Summary | string {
  const fn = w.byName.get(fnName);
  if (fn === undefined) return `no body for ${fnName}`;
  if (fn.async === true || (fn as { generator?: unknown }).generator !== undefined) return "it is async or a generator";
  const captured = new Set((fn.captures ?? []).map((c) => c.localId));
  // a number or boolean capture is part of the runtime's key: its value at the turn, read from the closure
  for (const c of fn.captures ?? []) if (c.type.kind !== "dyn" && c.type.kind !== "f64" && c.type.kind !== "bool") return `the capture ${c.localId} is a ${c.type.kind}`;
  const out: Summary = { shape: null, limited: null, own: null };
  const operands = fn.params.map((p) => p.localId).filter((id) => id !== self);
  /** the operand of this body an expression hands on unchanged, or -1 */
  const operand = (e: unknown): number => {
    while (isNode(e) && e.kind === "dynFrom") e = e["value"];
    const id = varOf(e);
    return id === null ? -1 : operands.indexOf(id);
  };
  const limit = (str: number, len: number): boolean => {
    if (str < 0 || len < 0) return fail("a short store whose string and width are not the writer's operands");
    if (out.limited !== null && (out.limited.str !== str || out.limited.len !== len)) return fail("two short stores of different operands");
    out.limited = { str, len };
    return true;
  };
  /** what was stored at the position and not yet counted into it: a number of bytes or the local that says how many */
  let pending: number | string | null = null;
  const equal = new Map<string, number>();
  let why: string | null = null;
  const fail = (s: string): false => {
    why ??= s;
    return false;
  };
  const join = (s: Summary): boolean => {
    if (s.own !== null) {
      if (out.own !== null && out.own !== s.own) return fail("it looks up two methods by name");
      out.own = s.own;
    }
    if (s.shape === null) return true;
    if (out.shape === null) {
      out.shape = { ...s.shape };
      return true;
    }
    const o = out.shape;
    return o.cls === s.shape.cls && o.buf === s.shape.buf && o.pos === s.shape.pos ? true : fail("it writes through two shapes");
  };
  const shaped = (cls: string, buf: string, pos: string): boolean => join({ shape: { cls, buf, pos }, limited: null, own: null });

  const pure = (e: unknown): boolean => {
    if (!isNode(e)) return fail("an operand is not an expression");
    if (e.kind === "varRef") {
      const id = e["localId"] as string;
      if (id === self) return fail("the receiver is used as a value");
      return id.startsWith("%g.") ? fail(`it reads the module variable ${id}`) : true;
    }
    if (e.kind === "libCall") return PURE.has(e["fn"] as string) ? (e["args"] as unknown[]).every(pure) : fail(`it calls ${e["fn"] as string}`);
    if (!PURE_KINDS.has(e.kind!)) return fail(`it reads by ${e.kind}`);
    return children(e).every((c) => (isNode(c) ? pure(c) : Array.isArray(c) ? c.every(pure) : true));
  };

  /** a call of a method of the receiver's class, held to the same rule */
  const method = (callee: string, args: unknown[]): boolean => {
    if (pending !== null) return fail("it calls a method before counting a store");
    if (!isThis(args[0], self)) return fail(`it calls ${callee} on another receiver`);
    const target = w.byName.get(callee);
    if (target === undefined) return fail(`it calls ${callee}`);
    for (const a of args.slice(1)) if (!pure(a)) return false;
    const s = summarize(w, callee, target.params[0]?.localId ?? null);
    if (typeof s === "string") return fail(`${callee}: ${s}`);
    if (s.limited !== null && !limit(operand(args[1 + s.limited.str]), operand(args[1 + s.limited.len]))) return false;
    return join(s);
  };

  const expr = (e: unknown): boolean => {
    if (!isNode(e)) return fail("a statement without an expression");
    // the reuse pass's mark of a body that writes: the runtime's copy moves the same epoch (scr_bc_try)
    if (e.kind === "libCall" && e["fn"] === "cr.mark") return true;
    if (e.kind === "call") return method(e["callee"] as string, e["args"] as unknown[]);
    if (e.kind !== "dynInvoke" || e["methodKey"] !== undefined) return fail(`it does ${e.kind}`);
    const name = e["method"] as string;
    const args = e["args"] as unknown[];
    const recv = fieldOfThis(e["recv"], self);
    if (recv === null) {
      // `this.m(...)` in a plain function: the method of the one class its stores name
      if (!isThis(e["recv"], self)) return fail(`it calls ${name} on something other than the receiver or its buffer`);
      // every body the class holds for that name is judged: which of them the lookup runs is the runtime's choice
      const owners = (w.mod.classes ?? []).map((c) => bodiesOf(w, c.name, name)).filter((l) => l.length > 0);
      if (owners.length !== 1) return fail(`${owners.length} classes have a method ${name}`);
      if (pending !== null) return fail("it calls a method before counting a store");
      for (const a of args) if (!pure(a)) return false;
      for (const callee of owners[0]!) {
        const first = w.byName.get(callee)!.params[0]?.localId ?? null;
        const s = summarize(w, callee, callee.startsWith("%unbound.") ? null : first);
        if (typeof s === "string") return fail(`${callee}: ${s}`);
        if (s.limited !== null) return fail(`${callee} may write short, called by name`);
        if (!join(s)) return false;
      }
      return join({ shape: null, limited: null, own: name });
    }
    const store = STORES[name];
    if (store === undefined || args.length !== store.args) return fail(`it calls ${name} on its buffer`);
    if (pending !== null) return fail("two stores without counting the first");
    if (!pure(args[0])) return false;
    let at: unknown = args[1];
    while (isNode(at) && (at.kind === "dynFrom" || at.kind === "dynCheck")) at = at["value"];
    const pos = fieldOfThis(at, self);
    if (pos === null || pos.cls !== recv.cls) return fail(`${name} does not store at the position`);
    if (!shaped(recv.cls, recv.field, pos.field)) return false;
    if (typeof store.width === "number") pending = store.width;
    else {
      const local = varOf(args[store.width.arg]);
      if (local === null) return fail(`the length of ${name} is not a local`);
      pending = local;
    }
    // recorded only if it wrote all it was asked: the runtime holds the second operand to the UTF-8 length of the first, so the
    // store's string and width must be those two, which the accepting line below checks at the top
    if (store.limited === true && !limit(operand(args[0]), operand(args[(store.width as { arg: number }).arg]))) return false;
    return true;
  };

  /** `offset = offset + n` */
  const advance = (s: Node): boolean => {
    if (!isThis(s["obj"], self)) return fail("it writes a field of another object");
    if (out.shape === null || s["field"] !== out.shape.pos) return fail(`it writes the field ${s["field"] as string}`);
    if (pending === null) return fail("the position moves without a store");
    let v: unknown = s["value"];
    while (isNode(v) && (v.kind === "dynFrom" || v.kind === "dynCheck")) v = v["value"];
    let left: unknown;
    let right: unknown;
    if (isNode(v) && v.kind === "bin" && v["op"] === "+") [left, right] = [v["left"], v["right"]];
    else if (isNode(v) && v.kind === "libCall" && v["fn"] === "dyn.add") [left, right] = v["args"] as unknown[];
    else return fail("the position is not advanced by an addition");
    // `offset++` reads through ToNumber: the runtime takes a turn only with a number at the position, and every advance keeps it one
    const unwrap = (e: unknown): unknown => {
      while (isNode(e) && (e.kind === "dynFrom" || (e.kind === "libCall" && e["fn"] === "dyn.toNumber"))) e = e.kind === "dynFrom" ? e["value"] : (e["args"] as unknown[])[0];
      return e;
    };
    left = unwrap(left);
    right = unwrap(right);
    if (fieldOfThis(left, self)?.field !== out.shape.pos) return fail("the new position is not the old one plus a width");
    const by: number | string | null = isNode(right) && right.kind === "numLit" ? (right["value"] as number) : varOf(right);
    if (by !== pending) return fail("the position moves by another amount than the store wrote");
    pending = null;
    return true;
  };

  const list = (body: IrStmt[]): boolean => body.every(stmt);
  const stmt = (st: IrStmt): boolean => {
    const s = st as unknown as Node;
    switch (st.kind) {
      case "exprStmt":
        return expr(s["expr"]);
      case "return": {
        // the site drops the writer's result, and every call of a method in an accepted body drops it or returns it on
        let v: unknown = s["value"];
        while (isNode(v) && v.kind === "dynFrom") v = v["value"];
        if (v !== undefined && v !== null) {
          if (isNode(v) && v.kind === "call") {
            if (!expr(v)) return false;
          } else if (fieldOfThis(v, self) === null && !(isNode(v) && v.kind === "unitLit") && !pure(v)) return fail("it returns a value");
        }
        return pending === null ? true : fail("it returns before counting a store");
      }
      case "fieldSet":
        return advance(s);
      case "assign": {
        const id = s["localId"] as string;
        if (captured.has(id) || id.startsWith("%g.")) return fail(`it assigns ${id}`);
        if (pending !== null) return fail("it assigns between a store and its count");
        return pure(s["value"]);
      }
      case "varDecl":
        return s["init"] === null || s["init"] === undefined ? true : pure(s["init"]);
      case "block":
        return list(s["body"] as IrStmt[]);
      case "if": {
        if (!pure(s["cond"])) return false;
        const c = s["cond"] as Node;
        const lit = c.kind === "dynScalarEq" && isNode(c["right"]) && (c["right"] as Node).kind === "numLit" ? varOf(c["left"]) : null;
        const before: number | string | null = pending;
        if (lit !== null) equal.set(lit, (c["right"] as Node)["value"] as number);
        if (!list(s["then"] as IrStmt[])) return false;
        let then: number | string | null = pending;
        if (lit !== null) {
          if (then === equal.get(lit)) then = lit; // under `n === 8` a store of 8 bytes is a store of n
          equal.delete(lit);
        }
        pending = before;
        if (s["else_"] !== null && !list(s["else_"] as IrStmt[])) return false;
        return pending === then ? true : fail("the two branches leave different stores uncounted");
      }
      default:
        return fail(`a statement ${st.kind}`);
    }
  };

  if (!list(fn.body)) return why ?? "refused";
  if (pending !== null) return "a store is never counted";
  const short = out.limited as Summary["limited"];
  if (short !== null && !carried(fn.body, operands[short.str]!, operands[short.len]!)) return "it changes the string or the width of a short store";
  return out;
}

/** The string and width of a short store reach it unchanged: the one assignment allowed is the width's default, the string's UTF-8 length. */
function carried(body: IrStmt[], str: string, len: string): boolean {
  const unwrap = (e: unknown): unknown => (isNode(e) && e.kind === "dynFrom" ? unwrap(e["value"]) : e);
  const defaults = (e: unknown): boolean => {
    const v = unwrap(e) as Node;
    if (!isNode(v) || v.kind !== "libCall" || v["fn"] !== "buffer.byteLenDyn") return false;
    const [of, enc] = v["args"] as unknown[];
    const lit = unwrap(enc) as Node;
    return varOf(unwrap(of)) === str && isNode(lit) && lit.kind === "strLit" && lit["value"] === "utf8";
  };
  const ok = (st: IrStmt): boolean => {
    const s = st as unknown as Node;
    if (st.kind === "assign") return s["localId"] !== str && s["localId"] !== len;
    if (st.kind === "if") {
      const c = s["cond"] as Node;
      const then = s["then"] as IrStmt[];
      const only = then[0] as unknown as Node | undefined;
      if (s["else_"] === null && then.length === 1 && c.kind === "dynTest" && c["test"] === "undefined" && varOf(c["value"]) === len &&
          only !== undefined && only.kind === "assign" && only["localId"] === len && defaults(only["value"]))
        return true;
    }
    return lists(st).every((l) => l.every(ok));
  };
  return body.every(ok);
}

/* ── the sites ─────────────────────────────────────────────────────────── */

interface Site {
  fn: IrFunction;
  list: IrStmt[];
  stmt: IrStmt;
  call: Node;
  /** The list that holds the outermost loop around the site, and that loop. */
  holder: IrStmt[];
  loop: IrStmt;
}

const LOOPS = new Set(["for", "forOf", "while", "doWhile"]);

export function lists(s: IrStmt): IrStmt[][] {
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

/** The local an operand is read from by a property name. */
const readFrom = (e: unknown): string | null => (isNode(e) && e.kind === "dynKeyGet" ? varOf(e["value"]) : null);

export function siteCall(st: IrStmt): Node | null {
  if (st.kind !== "exprStmt") return null;
  const e = st.expr as unknown as Node;
  if (e.kind !== "dynInvoke" || e["method"] !== "call" || e["methodKey"] !== undefined) return null;
  const elem = readFrom(e["recv"]);
  const args = e["args"] as unknown[];
  if (elem === null || args.length < 2 || args.length > 3) return null;
  let self: unknown = args[0];
  if (isNode(self) && self.kind === "dynFrom") self = self["value"];
  if (varOf(self) === null) return null;
  return args.slice(1).every((a) => readFrom(a) === elem) && (e["recv"] as Node)["type"] !== undefined ? e : null;
}

/** `const elem = ...` directly in the loop's body, or `for (const elem of ...)`. */
function declaresElement(loop: IrStmt, elem: string | null): boolean {
  const l = loop as unknown as Node;
  return (l.kind === "forOf" && l["localId"] === elem) || (l["body"] as Node[]).some((s) => s.kind === "varDecl" && s["localId"] === elem);
}

function findSites(mod: IrModule): Site[] {
  const sites: Site[] = [];
  for (const fn of mod.functions) {
    if (fn.async === true || (fn as { generator?: unknown }).generator !== undefined) continue;
    const walk = (list: IrStmt[], around: { holder: IrStmt[]; loop: IrStmt }[]): void => {
      for (const s of list) {
        if (around.length > 0) {
          const call = siteCall(s);
          if (call !== null) {
            // the window belongs to the loop that declares the element, whose array says how long it is; with none, to the outermost
            const elem = readFrom(call["recv"]);
            const at = around.findLast((a) => declaresElement(a.loop, elem)) ?? around[0]!;
            sites.push({ fn, list, stmt: s, call, holder: at.holder, loop: at.loop });
          }
        }
        const inner = LOOPS.has(s.kind) ? [...around, { holder: list, loop: s }] : around;
        for (const l of lists(s)) walk(l, inner);
      }
    };
    walk(fn.body, []);
  }
  return sites;
}

/* ── the rewrite ───────────────────────────────────────────────────────── */

const lib = (fn: string, args: IrExpr[], type: IrType, loc: SrcLoc): IrExpr => ({ kind: "libCall", fn, args, type, loc }) as IrExpr;

/* What the loop indexes to get the element the writer and its operands are read from: `const p = all[i]` directly in the loop body, or
 * `for (const p of all)`, with `all` a local the loop does not declare. Null where the loop has another form: it gets a window at any length. */
function indexed(site: Site): IrExpr | null {
  const call = site.call;
  const elem = readFrom(call["recv"]);
  const loop = site.loop as unknown as Node;
  let all: Node | null = null;
  if (loop.kind === "forOf" && loop["localId"] === elem) all = loop["iterable"] as Node;
  else {
    for (const s of loop["body"] as Node[]) {
      if (s.kind !== "varDecl" || s["localId"] !== elem || !isNode(s["init"])) continue;
      const init = s["init"];
      if ((init.kind === "dynKeyGet" || init.kind === "dynIndex") && isNode(init["value"])) all = init["value"];
    }
  }
  const name = varOf(all);
  if (name === null || (all!["type"] as IrType).kind !== "dyn") return null;
  const declares = (n: unknown): boolean =>
    Array.isArray(n) ? n.some(declares) : isNode(n) && ((n.kind === "varDecl" && n["localId"] === name) || children(n).some(declares));
  return declares(loop) ? null : (all as unknown as IrExpr);
}

// a second copy of an expression, for the second copy of the turn; types and locations are shared as everywhere
const copy = <T>(v: T): T =>
  (Array.isArray(v) ? v.map(copy) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "type" || k === "loc" ? x : copy(x)])) : v) as T;

function rewrite(mod: IrModule, site: Site, id: number, shape: NonNullable<Summary["shape"]>, min: number): void {
  const { fn, stmt, call } = site;
  const loc = stmt.loc;
  const local = (name: string, type: IrType): IrLocal => {
    const l: IrLocal = { id: `%bc${id}.${name}`, name: `bc${id}_${name}`, type, mutable: true };
    fn.locals.push(l);
    return l;
  };
  const ref = (l: IrLocal): IrExpr => ({ kind: "varRef", localId: l.id, type: l.type, loc }) as IrExpr;
  const decl = (l: IrLocal, init: IrExpr | null): IrStmt => ({ kind: "varDecl", localId: l.id, init, loc });
  const boxed = (e: IrExpr): IrExpr => (e.type.kind === "dyn" ? e : ({ kind: "dynFrom", value: e, type: DYN, loc } as IrExpr));
  const undef = (): IrExpr => boxed({ kind: "unitLit", unit: "undefined", type: { kind: "undefinedT" }, loc } as unknown as IrExpr);
  const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc }) as IrExpr;

  const cls = (mod.classes ?? []).find((c) => c.name === shape.cls)!;
  const fieldType = (name: string): IrType => cls.fields.find((f) => f.name === name)!.type;
  const objType = { kind: "object", className: shape.cls } as IrType;
  // the turn is built of its own copy of the call: the statement as written stays for the loops that get no window
  const args = copy(call["args"] as IrExpr[]);
  const recv = copy(call["recv"] as IrExpr);
  const all = indexed(site);

  const win = local("window", DYN);
  const writer = local("writer", recv.type);
  const self = local("self", DYN);
  const value = local("value", args[1]!.type);
  const length = args.length === 3 ? local("length", args[2]!.type) : null;
  const obj = local("obj", objType);
  const at = local("at", F64);

  const field = (name: string): IrExpr => ({ kind: "fieldGet", obj: ref(obj), className: shape.cls, field: name, type: fieldType(name), loc }) as IrExpr;
  const narrow: IrStmt = { kind: "assign", localId: obj.id, value: { kind: "dynCheck", value: ref(self), type: objType, loc } as IrExpr, loc };
  const moved: IrExpr = fieldType(shape.pos).kind === "dyn" ? boxed(ref(at)) : ref(at);
  const made: IrStmt = { kind: "exprStmt", expr: { ...call, recv: ref(writer), args: [ref(self), ref(value), ...(length === null ? [] : [ref(length)])] } as unknown as IrExpr, loc };
  const isClass: IrExpr = { kind: "dynTest", test: "class", className: shape.cls, value: ref(self), type: BOOL, loc } as unknown as IrExpr;

  // the order of the original: the writer is read, then the operands, left to right
  const turn: IrStmt[] = [
    decl(writer, recv),
    decl(self, boxed(args[0]!)),
    decl(value, args[1]!),
    ...(length === null ? [] : [decl(length, args[2]!)]),
    decl(obj, null),
    decl(at, num(-1)),
    {
      kind: "if",
      cond: isClass,
      then: [
        narrow,
        {
          kind: "assign",
          localId: at.id,
          value: lib("bc.try", [ref(win), boxed(ref(writer)), boxed(ref(value)), length === null ? undef() : boxed(ref(length)), ref(self), boxed(field(shape.buf)), boxed(field(shape.pos))], F64, loc),
          loc,
        },
      ],
      else_: null,
      loc,
    },
    {
      kind: "if",
      cond: { kind: "bin", op: "<", left: ref(at), right: num(0), type: BOOL, loc } as IrExpr,
      then: [
        made,
        { kind: "if", cond: isClass, then: [narrow, { kind: "exprStmt", expr: lib("bc.keep", [ref(win), boxed(field(shape.buf)), boxed(field(shape.pos))], VOID, loc), loc }], else_: null, loc },
      ],
      else_: [{ kind: "fieldSet", obj: ref(obj), className: shape.cls, field: shape.pos, value: moved, loc } as unknown as IrStmt],
      loc,
    },
  ];
  const hasWindow: IrExpr = { kind: "dynTest", test: "array", value: ref(win), type: BOOL, loc } as unknown as IrExpr;
  site.list.splice(site.list.indexOf(stmt), 1, { kind: "if", cond: hasWindow, then: turn, else_: [stmt], loc });
  const bound = all === null ? undef() : copy(all);
  site.holder.splice(site.holder.indexOf(site.loop), 0, decl(win, lib("bc.new", [bound, num(min)], DYN, loc)));
}

/* The fewest elements a loop must index to get a window. SCRIPTC_BYTECOPY_MIN overrides it (tests: 0 copies in every loop). */
const MIN_TURNS = 64;

/** The pass. Returns what it saw and did, one line each (printed under SCRIPTC_BYTECOPY=report). */
export function byteCopyPass(mod: IrModule): string[] {
  const report: string[] = [];
  const mode = process.env["SCRIPTC_BYTECOPY"];
  if (mode === "0" || (mode === undefined && process.env["SCRIPTC_CALLREUSE"] === "0")) return report;
  // as the call reuse: a library is entered by its host
  if (mod.lib !== undefined) return ["BYTECOPY off: a library build"];
  if (mod.embedded !== undefined) return ["BYTECOPY off: the program embeds modules for the engine"];
  const sites = findSites(mod);
  if (sites.length === 0) return ["BYTECOPY summary sites=0 writers=0"];
  const byName = new Map(mod.functions.map((f) => [f.name, f]));
  const w: Walk = { mod, byName, memo: new Map() };
  // every closure the program makes may be the writer of a turn; the runtime looks its body up
  const bodies = new Set<string>();
  const visit = (n: unknown): void => {
    if (Array.isArray(n)) {
      for (const x of n) visit(x);
      return;
    }
    if (!isNode(n)) return;
    if (n.kind === "closure") bodies.add(n["fnName"] as string);
    for (const c of children(n)) visit(c);
  };
  for (const f of mod.functions) visit(f.body);
  const accepted: { name: string; own: string | null; flags: number }[] = [];
  let shape: Summary["shape"] = null;
  for (const name of [...bodies].sort()) {
    const s = summarize(w, name, null);
    if (typeof s === "string") {
      report.push(`BYTECOPY refused ${name}: ${s}`);
      continue;
    }
    if (s.shape === null) continue;
    shape ??= s.shape;
    if (s.shape.cls !== shape.cls || s.shape.buf !== shape.buf || s.shape.pos !== shape.pos) {
      report.push(`BYTECOPY refused ${name}: a second shape (${s.shape.cls} ${s.shape.buf} ${s.shape.pos})`);
      continue;
    }
    // flags: 1 a store may be short; from bit 8 the number captures, from bit 16 the boolean ones, a bit each
    let flags = s.limited !== null ? 1 : 0;
    const caps = w.byName.get(name)!.captures ?? [];
    caps.forEach((c, i) => {
      if (i < 8 && (c.type.kind === "f64" || c.type.kind === "bool")) flags |= 1 << ((c.type.kind === "f64" ? 8 : 16) + i);
    });
    if (caps.some((c, i) => i >= 8 && c.type.kind !== "dyn")) {
      report.push(`BYTECOPY refused ${name}: a number capture past the eighth`);
      continue;
    }
    accepted.push({ name, own: s.own, flags });
    report.push(`BYTECOPY accepted ${name}${s.limited !== null ? " limited" : ""}${s.own === null ? "" : ` own=${s.own}`}`);
  }
  let refused: string | null = null;
  if (shape !== null) {
    const cls = (mod.classes ?? []).find((c) => c.name === shape!.cls);
    // a subclass may replace a method the summary followed
    if (cls === undefined) refused = `no class ${shape.cls}`;
    else if ((mod.classes ?? []).some((c) => c.base === cls.name)) refused = `${cls.name} has a subclass`;
    else if (cls.fields.every((f) => f.name !== shape!.buf) || cls.fields.every((f) => f.name !== shape!.pos)) refused = "the fields are not declared";
    else if (!["f64", "dyn"].includes(cls.fields.find((f) => f.name === shape!.pos)!.type.kind)) refused = "the position is neither a number nor untyped";
  }
  report.push(`BYTECOPY summary sites=${sites.length} writers=${accepted.length}${shape === null ? "" : ` class=${shape.cls}`}${refused === null ? "" : ` refused: ${refused}`}`);
  for (const s of sites) report.push(`BYTECOPY site in ${s.fn.name}`);
  if (mode === "report" || shape === null || accepted.length === 0 || refused !== null) return report;
  const min = Number(process.env["SCRIPTC_BYTECOPY_MIN"] ?? MIN_TURNS);
  // judged on the loops as written; wrapped around them once their sites are rewritten
  const turns = turnCopyJudge(w, shape, sites.map((s) => s.stmt), report);
  sites.forEach((site, i) => rewrite(mod, site, i, shape!, min));
  turnCopyRewrite(mod, shape, turns, min);
  mod.byteCopy = { fns: accepted, mode: mode === "audit" ? 1 : mode === "plant" ? 2 : mode === "nobump" ? 3 : 0 };
  return report;
}
