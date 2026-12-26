/* A keyed read `r[k]` of a record with many members: a table built at compile time (hash and displacement, so one probe and one name compare) in place of a chain
 * of string compares. MEASURED (2,151 members): the chain costs 2.7 us a read, the table 58 ns; the two cross between 32 and 48 members. The lookup is
 * scr_keytab_find (runtime); the hash and the slot mix here must stay equal to its. */
import { typeKey } from "../ir/nodes.js";
import type { IrType } from "../ir/nodes.js";

export const KEYED_TABLE_MIN = 48;
/** More member types than this would be as much code as the chain saves. */
const MAX_CLASSES = 16;

export interface KeyedTable {
  slots: number[];
  disp: number[];
  /** in member order: the name's place in `blob`, and the member's type class */
  entries: { off: number; len: number; cls: number }[];
  blob: number[];
  /** the member types, by class */
  classes: IrType[];
}

function hash(bytes: Uint8Array): number {
  let h = 2166136261;
  for (const b of bytes) h = Math.imul(h ^ b, 16777619) >>> 0;
  return h;
}
function slotOf(h: number, d: number, m: number): number {
  const v = Math.imul((h >>> 8) ^ Math.imul(d, 0x9e3779b1), 0x85ebca6b) >>> 0;
  return (v ^ (v >>> 16)) & (m - 1);
}

/** The table for these members, or null when the chain stays (small record, a name the bytes cannot spell, too many member types). */
export function keyedTable(fields: readonly { name: string; type: IrType }[]): KeyedTable | null {
  const n = fields.length;
  if (n < KEYED_TABLE_MIN || n >= 0xffff) return null;
  const classes: IrType[] = [];
  const byKey = new Map<string, number>();
  const blob: number[] = [];
  const entries: KeyedTable["entries"] = [];
  const hashes: number[] = [];
  const encoder = new TextEncoder();
  for (const f of fields) {
    if (/\p{Surrogate}/u.test(f.name)) return null;
    const bytes = encoder.encode(f.name);
    if (bytes.length >= 0xffff) return null;
    const k = typeKey(f.type);
    let cls = byKey.get(k);
    if (cls === undefined) {
      byKey.set(k, (cls = classes.length));
      classes.push(f.type);
    }
    entries.push({ off: blob.length, len: bytes.length, cls });
    for (const b of bytes) blob.push(b);
    hashes.push(hash(bytes));
  }
  if (classes.length > MAX_CLASSES || new Set(hashes).size !== n) return null;
  let m = 1;
  while (m < n * 1.25) m *= 2;
  let r = 1;
  while (r < n / 3) r *= 2;
  const buckets: number[][] = Array.from({ length: r }, () => []);
  hashes.forEach((h, i) => buckets[h & (r - 1)]!.push(i));
  const slots = new Array<number>(m).fill(0);
  const disp = new Array<number>(r).fill(0);
  for (const b of buckets.map((_, i) => i).sort((x, y) => buckets[y]!.length - buckets[x]!.length || x - y)) {
    const members = buckets[b]!;
    if (members.length === 0) continue;
    let d = 0;
    for (;; d++) {
      if (d > 0xffff) return null;
      const at = members.map((i) => slotOf(hashes[i]!, d, m));
      if (new Set(at).size !== at.length || at.some((s) => slots[s] !== 0)) continue;
      at.forEach((s, j) => (slots[s] = members[j]! + 1));
      break;
    }
    disp[b] = d;
  }
  return { slots, disp, entries, blob, classes };
}
