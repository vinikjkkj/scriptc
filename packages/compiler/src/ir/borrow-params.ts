/* Borrowed parameters. A refcounted parameter of a plain function that the body never writes is read, not owned: the direct-call entry does not
 * release it and a direct caller does not take a reference for a plain local (the binding holds one for the whole call). Every read that keeps
 * the value (return, store, capture by value) already takes its own reference, so what the body does with the value needs no rule.
 *
 * The function keeps its ordinary owning symbol as a thin wrapper (call the borrowing body, then release), so everything that reaches it by
 * another road (function values, vtables, generated glue) is unchanged. Only `call` nodes are retargeted.
 *
 * Left owned: async and generator bodies (parameters outlive the call), lifted closures, boxed parameters (the raw value moves into the box),
 * and any parameter some node writes (the write releases the old value). */
import { isRefCounted, type IrFunction, type IrModule } from "./nodes.js";

const WRITERS: ReadonlySet<string> = new Set(["varDecl", "assign", "assignExpr", "incDec", "forOf"]);

/** Every local some node under `body` writes. Structural, so a new node kind cannot be forgotten by an enumeration of arms. */
function writtenLocals(body: unknown): Set<string> {
  const out = new Set<string>();
  const seen = new Set<object>();
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object" || seen.has(n)) return;
    seen.add(n);
    if (Array.isArray(n)) {
      for (const v of n) walk(v);
      return;
    }
    const rec = n as Record<string, unknown>;
    if (typeof rec["kind"] === "string" && WRITERS.has(rec["kind"]) && typeof rec["localId"] === "string") out.add(rec["localId"]);
    for (const k in rec) walk(rec[k]);
  };
  walk(body);
  return out;
}

function borrowedMask(fn: IrFunction): boolean[] | null {
  if (fn.async === true || fn.generator !== undefined || fn.captures !== undefined || fn.params.length === 0) return null;
  const written = writtenLocals(fn.body);
  const mask = fn.params.map((p) => {
    if (!isRefCounted(p.type) || p.type.kind === "caught") return false;
    const local = fn.locals.find((l) => l.id === p.localId);
    return local !== undefined && local.boxed !== true && !written.has(p.localId);
  });
  return mask.includes(true) ? mask : null;
}

const cache = new WeakMap<IrModule, ReadonlyMap<string, readonly boolean[]>>();

/** Function name -> which parameters its borrowing entry takes without a reference. */
export function borrowedParams(mod: IrModule): ReadonlyMap<string, readonly boolean[]> {
  const hit = cache.get(mod);
  if (hit !== undefined) return hit;
  const out = new Map<string, readonly boolean[]>();
  for (const fn of mod.functions) {
    const mask = borrowedMask(fn);
    if (mask !== null) out.set(fn.name, mask);
  }
  cache.set(mod, out);
  return out;
}

/** The suffix of the borrowing entry's symbol. `$` cannot come out of the name mangler. */
export const BORROW_SUFFIX = "$b";
