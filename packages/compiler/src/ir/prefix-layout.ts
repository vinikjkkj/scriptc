/* A NARROWED STORED RECORD IS THE STORED RECORD, by layout. A struct view of a record source (`recordSrcView`) builds a second record
 * object that stands for the source. Where the narrow shape's fields can be laid out FIRST in the source's struct, that object is not
 * needed: the narrowing is a retain of the source, typed as the narrow shape. Reads, writes, releases and traces of the narrow type
 * work at the offsets both structs share. A surface that enumerates the whole object (JSON, the dynamic form, the recordIsView arms
 * marked `whole`) asks the object's cycle-header kind and answers as the wide shape.
 *
 * The pass runs after lowering. A pair takes the layout only when every condition below holds; every other pair keeps the view object
 * it had, so declining is never a copy. */
import { typeKey } from "./nodes.js";
import type { IrModule, IrRecordShape } from "./nodes.js";

/** The bytes of the hidden own-key mask: [0] = valid, then one bit per field (backend emit-shapes.ts ownMaskBytes). */
const maskBytes = (fields: number): number => 1 + Math.ceil(fields / 8);

/** Why the pair (wide source, narrow target) cannot take the layout, or null. */
function refusal(wide: IrRecordShape, narrow: IrRecordShape): string | null {
  // Both carry the view slot: it puts them on the collected heap, so each has a header kind to tell them apart, and the slot is what
  // the narrow type's surfaces already test.
  if (wide.view !== true || narrow.view !== true) return "a shape without the view slot";
  for (const s of [wide, narrow]) {
    if (s.tuple === true || s.builtin !== undefined) return "a tuple or builtin shape";
    if (s.indexValue !== undefined) return "an index signature";
    if (s.tostr || s.keyList || s.keyOrders || s.canon) return "a hidden slot the layout does not place";
  }
  if ((wide.ownmask === true) !== (narrow.ownmask === true) || (wide.srcproto === true) !== (narrow.srcproto === true)) return "different hidden slots";
  if (wide.ownmask === true && maskBytes(wide.fields.length) !== maskBytes(narrow.fields.length)) return "own-key masks of different sizes";
  const byName = new Map(wide.fields.map((f) => [f.name, f]));
  for (const f of narrow.fields) {
    const w = byName.get(f.name);
    if (w === undefined || typeKey(w.type) !== typeKey(f.type)) return "a narrow field the wide shape does not hold at the same type";
  }
  if (wide.fields.length <= narrow.fields.length) return "no extra field";
  const narrowNames = new Set(narrow.fields.map((f) => f.name));
  // An extra member the narrow release would not see: only plain numbers, which own nothing and fill one 8 byte member each.
  if (wide.fields.some((f) => !narrowNames.has(f.name) && f.type.kind !== "f64")) return "an extra field that is not a number";
  return null;
}

export function prefixLayoutPass(mod: IrModule): void {
  const records = new Map((mod.records ?? []).map((r) => [r.id, r]));
  type Site = { srcShapeId: string; shapeId: string; prefix?: true };
  const sites: Site[] = [];
  const stack: unknown[] = [mod.functions];
  const seen = new Set<object>();
  while (stack.length > 0) {
    const n = stack.pop();
    if (n === null || typeof n !== "object" || seen.has(n)) continue;
    seen.add(n);
    if (Array.isArray(n)) {
      for (const x of n) stack.push(x);
      continue;
    }
    if ((n as { kind?: unknown }).kind === "recordSrcView") sites.push(n as Site);
    for (const v of Object.values(n)) if (v !== null && typeof v === "object") stack.push(v);
  }
  if (sites.length === 0) return;
  const pairs = new Map<string, { wide: string; narrow: string }>();
  for (const s of sites) pairs.set(`${s.srcShapeId}->${s.shapeId}`, { wide: s.srcShapeId, narrow: s.shapeId });
  const verdict = new Map<string, string | null>();
  for (const [key, p] of pairs) {
    const wide = records.get(p.wide);
    const narrow = records.get(p.narrow);
    verdict.set(key, p.wide.startsWith("%class:") ? "a class source" : wide === undefined || narrow === undefined ? "an unknown shape" : refusal(wide, narrow));
  }
  // One struct has one prefix: a wide shape with two eligible targets, a narrow one with two eligible sources, and any chain or cycle of
  // eligible pairs are all left as views.
  const eligible = [...pairs].filter(([key]) => verdict.get(key) === null);
  const asWide = new Map<string, number>();
  const asNarrow = new Map<string, number>();
  for (const [, p] of eligible) {
    asWide.set(p.wide, (asWide.get(p.wide) ?? 0) + 1);
    asNarrow.set(p.narrow, (asNarrow.get(p.narrow) ?? 0) + 1);
  }
  for (const [key, p] of eligible) {
    if (asWide.get(p.wide)! > 1) verdict.set(key, "the wide shape has two narrowings");
    else if (asNarrow.get(p.narrow)! > 1) verdict.set(key, "the narrow shape has two wide sources");
    else if (asNarrow.has(p.wide) || asWide.has(p.narrow)) verdict.set(key, "a chain or cycle of narrowings");
  }
  let applied = 0;
  for (const [key, p] of pairs) {
    if (verdict.get(key) !== null) continue;
    const wide = records.get(p.wide)!;
    const narrow = records.get(p.narrow)!;
    const byName = new Map(wide.fields.map((f) => [f.name, f]));
    const narrowNames = new Set(narrow.fields.map((f) => f.name));
    // The listing order stays the source's: only the storage order moves.
    wide.declaredOrder ??= wide.fields.map((f) => f.name);
    wide.fields = [...narrow.fields.map((f) => byName.get(f.name)!), ...wide.fields.filter((f) => !narrowNames.has(f.name))];
    narrow.pad = wide.fields.length - narrow.fields.length;
    narrow.wider = wide.id;
    wide.lead = narrow.fields.length;
    applied++;
  }
  for (const s of sites) if (verdict.get(`${s.srcShapeId}->${s.shapeId}`) === null) s.prefix = true;
  if (process.env["SCRIPTC_LAYOUT_WHY"] !== undefined) {
    for (const [key, why] of verdict) {
      const p = pairs.get(key)!;
      const desc = (id: string): string => {
        const r = records.get(id);
        if (r === undefined) return id;
        const slots = (["view", "ownmask", "srcproto", "tostr", "keyList", "keyOrders", "canon", "indexValue", "tuple", "builtin", "declaredOrder"] as const).filter((k) => r[k] !== undefined && (r[k] as unknown) !== false);
        return `${id}{${r.fields.map((f) => `${f.name}:${f.type.kind}`).join(",")}}(${slots.join(" ")})`;
      };
      process.stderr.write(`[layout] ${key} ${why === null ? "prefix" : `view: ${why}`} ${desc(p.wide)} => ${desc(p.narrow)}\n`);
    }
    process.stderr.write(`[layout] ${applied} of ${pairs.size} struct-view pairs by layout\n`);
  }
}
