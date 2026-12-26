/* LAZY FUNCTION SLOTS OF A VIEW. A checked cast of an object to a record with method members used to build one adapter closure per method at
 * the cast, read or not. On a marked shape the cast still reads and checks every member in the same order, and throws what it threw, but a
 * function member's slot holds the dynamic function itself, tagged; the first read of the member builds the adapter and keeps it in the slot.
 *
 * The tag is a non-canonical address bit, so any reader that does not know about it faults instead of answering (runtime scr_lazy_clo_*).
 * A shape is marked only when every IR node that names it is one of the readers below: the record read (which fills the slot), the view
 * test and the view itself, the literal (never tagged) and a write of a member that is not a function. Every function member must also be one
 * every dynamic function converts to, so the conversion left for the first read cannot throw there. */
import { canAdaptDynFuncTo, dynRestApplyable } from "./nodes.js";
import type { IrFunction, IrRecordShape, IrUnionDef } from "./nodes.js";

const KNOWN = new Set(["recordGet", "recordIsView", "recordView", "recordLit"]);

export function markLazyFuncSlots(functions: readonly IrFunction[], records: readonly IrRecordShape[], unions: readonly IrUnionDef[]): void {
  const byId = new Map(records.map((s) => [s.id, s]));
  const unionsById = new Map(unions.map((u) => [u.id, u]));
  const cand = new Map<string, IrRecordShape>();
  for (const s of records) {
    if (s.tuple === true || s.indexValue !== undefined) continue;
    const fns = s.fields.flatMap((f) => (f.type.kind === "func" ? [f.type] : []));
    const late = fns.every((t) => (t.restIn !== true || dynRestApplyable(t)) && canAdaptDynFuncTo(t, (id) => byId.get(id), (id) => unionsById.get(id)));
    if (fns.length > 0 && late) cand.set(s.id, s);
  }
  if (cand.size === 0) return;
  const walked = new Set<object>();
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object" || walked.has(n)) return;
    walked.add(n);
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    const o = n as Record<string, unknown>;
    const id = o["shapeId"];
    const kind = o["kind"];
    if (typeof id === "string" && kind !== "record" && typeof kind === "string" && !KNOWN.has(kind)) {
      const s = cand.get(id);
      if (s !== undefined && !(kind === "recordSet" && s.fields.find((f) => f.name === o["field"])?.type.kind !== "func")) cand.delete(id);
    }
    for (const k of Object.keys(o)) if (k !== "loc") walk(o[k]);
  };
  for (const fn of functions) walk(fn.body);
  for (const s of cand.values()) s.lazyFn = true;
}
