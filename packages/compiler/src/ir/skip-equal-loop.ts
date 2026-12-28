/* A LOOP THAT LOOKS FOR THE FIRST DIFFERENCE OF TWO BYTE RANGES:
 *
 *     for (let k = start; k < end; k += 1) { const x = a[i + k]; const y = b[j + k]; if (x !== y) ... }     (or `if (a[..] !== b[..]) ...`)
 *
 * An iteration whose two bytes are equal and in range does nothing, so the loop may start at the first one that is not: `start` becomes
 * bytes.skipEqual(...), which answers the first counter value where the bytes differ, an index leaves either value, or the range ends. It
 * answers `start` itself unless every bound is an integer, and it reads nothing outside the two values. The loop then runs as written from
 * there, so what the `if` does, what an index past the end reads and how the loop ends are all the loop's own. */
import { indexParts, operand, stepsByOne } from "./copy-ascii-loop.js";
import type { IrExpr, IrFunction, IrLocal, IrModule, IrStmt } from "./nodes.js";
import { F64 } from "./nodes.js";

type ForStmt = Extract<IrStmt, { kind: "for" }>;
type VarRef = Extract<IrExpr, { kind: "varRef" }>;

/** A binding of this function that is read where it lives, with no dead zone: the runtime call may evaluate it before the loop would. */
function settled(e: IrExpr, locals: ReadonlyMap<string, IrLocal>): boolean {
  if (e.kind === "numLit") return true;
  if (e.kind !== "varRef") return false;
  const local = locals.get(e.localId);
  return local !== undefined && local.tdz !== true;
}

interface Read {
  readonly arr: VarRef;
  readonly base: IrExpr;
  readonly shift: IrExpr;
}

/** `bytes[base + (counter - shift)]` over a Uint8Array or Buffer, or null. */
function byteRead(e: IrExpr, counter: string, locals: ReadonlyMap<string, IrLocal>): Read | null {
  if (e.kind !== "bytesIntrinsic" || e.method !== "get" || e.args.length !== 1) return null;
  const arr = e.receiver;
  if (arr.kind !== "varRef" || arr.type.kind !== "bytes" || arr.type.elem !== "u8" || !settled(arr, locals)) return null;
  const parts = indexParts(e.args[0]!, counter);
  if (parts === null || !settled(parts.base, locals) || !settled(parts.shift, locals)) return null;
  return { arr, ...parts };
}

/** The two reads of the one `if (x !== y)` that is the whole effect of an iteration, or null. */
function comparedReads(body: readonly IrStmt[], counter: string, locals: ReadonlyMap<string, IrLocal>): [Read, Read] | null {
  const test = body[body.length - 1];
  if (test === undefined || test.kind !== "if" || test.else_ !== null) return null;
  const c = test.cond;
  if (c.kind !== "bin" || c.op !== "!==") return null;
  let left: IrExpr = c.left;
  let right: IrExpr = c.right;
  if (body.length === 3) {
    const [x, y] = body;
    if (x!.kind !== "varDecl" || y!.kind !== "varDecl" || x!.init === null || y!.init === null) return null;
    if (left.kind !== "varRef" || right.kind !== "varRef" || left.localId !== x!.localId || right.localId !== y!.localId) return null;
    left = x!.init;
    right = y!.init;
  } else if (body.length !== 1) return null;
  const a = byteRead(left, counter, locals);
  const b = byteRead(right, counter, locals);
  return a !== null && b !== null ? [a, b] : null;
}

function skipStart(loop: ForStmt, locals: ReadonlyMap<string, IrLocal>): IrExpr | null {
  const { init, cond, update } = loop;
  if (init === null || init.kind !== "varDecl" || init.init === null || cond === null || update === null) return null;
  const counter = init.localId;
  const local = locals.get(counter);
  if (local === undefined || local.boxed === true || local.type.kind !== "f64") return null;
  if (cond.kind !== "bin" || cond.op !== "<" || cond.left.kind !== "varRef" || cond.left.localId !== counter) return null;
  const end = cond.right;
  const start = init.init;
  if (!operand(start, counter) || !settled(start, locals) || !operand(end, counter) || !settled(end, locals) || !stepsByOne(update, counter)) return null;
  let body: IrStmt[] = loop.body;
  while (body.length === 1 && body[0]!.kind === "block") body = (body[0] as Extract<IrStmt, { kind: "block" }>).body;
  const reads = comparedReads(body, counter, locals);
  if (reads === null) return null;
  const [a, b] = reads;
  const copy = (e: IrExpr): IrExpr => ({ ...e }) as IrExpr;
  return {
    kind: "libCall",
    fn: "bytes.skipEqual",
    args: [a.arr, a.base, a.shift, b.arr, b.base, b.shift, start, end].map(copy),
    type: F64,
    loc: loop.loc,
  };
}

function rewrite(fn: IrFunction): void {
  const locals = new Map<string, IrLocal>(fn.locals.map((l) => [l.id, l]));
  const visit = (n: unknown): void => {
    if (n === null || typeof n !== "object") return;
    const stmt = n as IrStmt;
    if (!Array.isArray(n) && stmt.kind === "for") {
      const from = skipStart(stmt, locals);
      if (from !== null && stmt.init !== null && stmt.init.kind === "varDecl") stmt.init = { ...stmt.init, init: from };
    }
    for (const key in n) if (key !== "loc" && key !== "type") visit((n as Record<string, unknown>)[key]);
  };
  visit(fn.body);
}

export function skipEqualLoopPass(mod: IrModule): void {
  for (const fn of mod.functions) rewrite(fn);
}
