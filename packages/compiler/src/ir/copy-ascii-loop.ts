/* A LOOP THAT COPIES ASCII TEXT INTO BYTES:
 *
 *     for (let i = start; i < end; i += 1) out[o + (i - s)] = str.charCodeAt(i)      (also out[i], out[o + i], out[i + o])
 *
 * Each iteration costs a charCodeAt, a double index and a bounds-checked store. This pass puts ONE runtime test in front of the loop
 * (bytes.copyAsciiLoop): when every value is an integer, the whole source range is inside an all-ASCII string and the whole target range is inside a
 * Uint8Array or Buffer, the runtime copies the range and the loop is skipped. In every other case it answers false before touching anything and the
 * loop runs as written, so NaN, fractional and out-of-range bounds, short targets and other text keep their exact behaviour.
 *
 * The shape is closed on purpose. The body is that one store, so nothing in it can write the counter, replace or resize either value, call out,
 * throw or leave early; the counter is declared by the loop and mentioned nowhere else, so its final value cannot be read. */
import type { IrExpr, IrFunction, IrLocal, IrModule, IrStmt } from "./nodes.js";
import { BOOL, F64 } from "./nodes.js";

type ForStmt = Extract<IrStmt, { kind: "for" }>;
type VarRef = Extract<IrExpr, { kind: "varRef" }>;

/** An operand the test may evaluate again: a number literal, or a number binding other than the counter. */
export function operand(e: IrExpr, counter: string): boolean {
  return e.type.kind === "f64" && (e.kind === "numLit" || (e.kind === "varRef" && e.localId !== counter));
}

const isCounter = (e: IrExpr, counter: string): boolean => e.kind === "varRef" && e.localId === counter;

/** `index` as base + (counter - shift), or null. */
export function indexParts(index: IrExpr, counter: string): { base: IrExpr; shift: IrExpr } | null {
  const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc: index.loc };
  if (isCounter(index, counter)) return { base: zero, shift: zero };
  if (index.kind !== "bin" || index.op !== "+") return null;
  if (operand(index.left, counter)) {
    const r = index.right;
    if (isCounter(r, counter)) return { base: index.left, shift: zero };
    if (r.kind === "bin" && r.op === "-" && isCounter(r.left, counter) && operand(r.right, counter)) return { base: index.left, shift: r.right };
    return null;
  }
  return isCounter(index.left, counter) && operand(index.right, counter) ? { base: index.right, shift: zero } : null;
}

/** `i += 1` / `i++` in statement position. */
export function stepsByOne(update: IrStmt, counter: string): boolean {
  if (update.kind === "exprStmt") return update.expr.kind === "incDec" && update.expr.op === "+" && update.expr.localId === counter;
  if (update.kind !== "assign" || update.localId !== counter) return false;
  const v = update.value;
  return v.kind === "bin" && v.op === "+" && isCounter(v.left, counter) && v.right.kind === "numLit" && v.right.value === 1;
}

/** How often the string `id` appears anywhere under `n` (declarations, reads, writes and captures all spell the id). */
function mentions(n: unknown, id: string): number {
  if (typeof n === "string") return n === id ? 1 : 0;
  if (n === null || typeof n !== "object") return 0;
  let count = 0;
  for (const key in n) if (key !== "loc" && key !== "type") count += mentions((n as Record<string, unknown>)[key], id);
  return count;
}

function guardOf(loop: ForStmt, fn: IrFunction, locals: ReadonlyMap<string, IrLocal>): IrExpr | null {
  const { init, cond, update } = loop;
  if (init === null || init.kind !== "varDecl" || init.init === null || cond === null || update === null) return null;
  const counter = init.localId;
  const local = locals.get(counter);
  if (local === undefined || local.boxed === true || local.type.kind !== "f64") return null;
  let body: IrStmt[] = loop.body;
  while (body.length === 1 && body[0]!.kind === "block") body = (body[0] as Extract<IrStmt, { kind: "block" }>).body;
  const store = body[0];
  if (body.length !== 1 || store === undefined || store.kind !== "bytesSet" || store.raw === true) return null;
  const { arr, value } = store;
  if (arr.kind !== "varRef" || arr.type.kind !== "bytes" || arr.type.elem !== "u8") return null;
  if (value.kind !== "strIntrinsic" || value.method !== "charCodeAt" || value.args.length !== 1 || !isCounter(value.args[0]!, counter)) return null;
  const str = value.receiver;
  if (str.kind !== "varRef" || str.type.kind !== "string") return null;
  if (cond.kind !== "bin" || cond.op !== "<" || !isCounter(cond.left, counter)) return null;
  const end = cond.right;
  const start = init.init;
  if (!operand(start, counter) || !operand(end, counter) || !stepsByOne(update, counter)) return null;
  const parts = indexParts(store.index, counter);
  if (parts === null) return null;
  if (mentions(loop, counter) !== mentions(fn.body, counter)) return null;
  const read = (e: IrExpr): IrExpr => ({ ...e }) as IrExpr;
  return {
    kind: "libCall",
    fn: "bytes.copyAsciiLoop",
    args: [read(arr as VarRef), read(parts.base), read(parts.shift), read(str), read(start), read(end)],
    type: BOOL,
    loc: loop.loc,
  };
}

function rewrite(fn: IrFunction): void {
  const locals = new Map<string, IrLocal>(fn.locals.map((l) => [l.id, l]));
  const visit = (n: unknown): void => {
    if (n === null || typeof n !== "object") return;
    if (!Array.isArray(n)) {
      for (const key in n) if (key !== "loc" && key !== "type") visit((n as Record<string, unknown>)[key]);
      return;
    }
    for (let i = 0; i < n.length; i++) {
      const stmt = n[i] as IrStmt;
      if (stmt !== null && typeof stmt === "object" && stmt.kind === "for") {
        const guard = guardOf(stmt, fn, locals);
        if (guard !== null) {
          n[i] = { kind: "if", cond: { kind: "unary", op: "!", operand: guard, type: BOOL, loc: stmt.loc }, then: [stmt], else_: null, loc: stmt.loc } satisfies IrStmt;
          continue;
        }
      }
      visit(n[i]);
    }
  };
  visit(fn.body);
}

export function copyAsciiLoopPass(mod: IrModule): void {
  for (const fn of mod.functions) rewrite(fn);
}
