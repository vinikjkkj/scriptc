/* LAZY FUNCTION SLOTS OF A VIEW. A checked cast of an object to a record with method members used to build one adapter closure per method at
 * the cast, read or not. On a marked shape the cast still reads and checks every member in the same order, and throws what it threw, but a
 * function member's slot holds the dynamic function itself, tagged; the first read of the member builds the adapter and keeps it in the slot.
 *
 * The tag is a non-canonical address bit, so any reader that does not know about it faults instead of answering (runtime scr_lazy_clo_*).
 * A shape is marked only when every IR node that names it is one of the readers below: the record read (which fills the slot), the view
 * test and the view itself, the literal (never tagged) and a write of a member that is not a function. Every function member must also be one
 * every dynamic function converts to, so the conversion left for the first read cannot throw there. */
import { canAdaptDynFuncTo, dynRestApplyable } from "./nodes.js";
import type { IrFunction, IrRecordShape, IrType, IrUnionDef } from "./nodes.js";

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
  if (cand.size > 0) for (const id of cand.keys()) if (unknownReaders(functions, cand).has(id)) cand.delete(id);
  for (const s of cand.values()) s.lazyFn = true;
}

/** A member that costs the same object at every read: what a lazy view may leave in the object. A record, array or container member converts to
 * a new copy at each read, so a shape with one keeps the eager build. */
export function lazyDataType(t: IrType, unions: { get(id: string): IrUnionDef | undefined }): boolean {
  if (t.kind === "union") return (unions.get(t.unionId)?.arms ?? [t]).every((a) => a.kind !== "union" && lazyDataType(a, unions));
  return t.kind === "f64" || t.kind === "bool" || t.kind === "string" || t.kind === "dyn" || t.kind === "undefinedT" || t.kind === "nullT";
}

/** LAZY DATA MEMBERS. A view reads every data member through its object (viewRewrite), so the copy a cast builds into the struct is read by
 * nothing unless some IR node outside the readers above names the shape. Only the shapes `granted` names (parameters of functions that dynamic
 * code calls) move the member's type check from the cast to the read. */
export function markLazyViews(functions: readonly IrFunction[], records: readonly IrRecordShape[], unions: readonly IrUnionDef[], granted: (s: IrRecordShape) => boolean): void {
  const unionsById = new Map(unions.map((u) => [u.id, u]));
  const cand = new Map<string, IrRecordShape>();
  for (const s of records) {
    if (s.view !== true || s.tuple === true || s.indexValue !== undefined || !granted(s)) continue;
    if (s.fields.some((f) => f.type.kind === "func") && s.lazyFn !== true) continue;
    if (s.fields.every((f) => f.type.kind === "func" || lazyDataType(f.type, unionsById))) cand.set(s.id, s);
  }
  if (cand.size === 0) return;
  const unknown = unknownReaders(functions, cand);
  const why = process.env["SCRIPTC_LAZY_VIEW_WHY"] !== undefined;
  const reads = new Map<string, number>();
  if (why) countReads(functions, reads);
  for (const s of cand.values()) {
    if (!unknown.has(s.id)) s.lazyData = true;
    if (why) process.stderr.write(`[lazyview] ${s.id} ${s.lazyData ? "lazy" : `eager (${unknown.get(s.id) ?? ""})`} reads=${reads.get(s.id) ?? 0} {${s.fields.map((f) => `${f.name}:${f.type.kind}`).join(",")}}\n`);
  }
}

function countReads(functions: readonly IrFunction[], reads: Map<string, number>): void {
  eachNode(functions, (o) => {
    if (o["kind"] === "recordGet" && typeof o["shapeId"] === "string") reads.set(o["shapeId"], (reads.get(o["shapeId"]) ?? 0) + 1);
  });
}

function eachNode(functions: readonly IrFunction[], visit: (o: Record<string, unknown>) => void): void {
  const walked = new Set<object>();
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object" || walked.has(n)) return;
    walked.add(n);
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    const o = n as Record<string, unknown>;
    visit(o);
    for (const k of Object.keys(o)) if (k !== "loc") walk(o[k]);
  };
  for (const fn of functions) walk(fn.body);
}

/** The candidates some node outside the known readers names, with the kind of one such node. */
function unknownReaders(functions: readonly IrFunction[], cand: ReadonlyMap<string, IrRecordShape>): Map<string, string> {
  const found = new Map<string, string>();
  eachNode(functions, (o) => {
    const id = o["shapeId"];
    const kind = o["kind"];
    if (typeof id !== "string" || typeof kind !== "string" || kind === "record" || KNOWN.has(kind)) return;
    const s = cand.get(id);
    if (s !== undefined && !(kind === "recordSet" && s.fields.find((f) => f.name === o["field"])?.type.kind !== "func")) found.set(id, kind);
  });
  return found;
}
