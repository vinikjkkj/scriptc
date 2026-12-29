interface Stores { get: (id: string) => string; extra: () => number }
interface Loose { readonly stores: { readonly get?: (id: string) => string }; readonly name: string }
interface Exact { readonly stores: Stores; readonly name: string }
interface Wide { stores: Stores; name: string; blob: number[]; held: (() => number)[]; destroy: () => string }
function ring(i: number): number {
  const w: Wide = { stores: { get: (id) => i + id, extra: () => i }, name: "n" + i, blob: new Array<number>(64).fill(i), held: [], destroy: () => "d" }
  const loose: Loose = w
  const exact: Exact = w
  w.held.push(() => loose.name.length + exact.stores.extra())
  const again: Loose = exact
  w.held.push(() => again.name.length)
  keep.push(w.held[0]!)
  return w.held[0]!() + w.held[1]!() + loose.stores.get!("x").length + exact.stores.get("y").length + again.stores.get!("z").length
}
import { readFileSync } from "node:fs"
let total = 0
const keep: (() => number)[] = []
for (let i = 0; i < 2000; i++) total += ring(i)
function rssKb(): number { return Number(readFileSync("/proc/self/status", "utf8").split("VmRSS:")[1]!.trim().split(" ")[0]) }
const before = rssKb()
for (let i = 0; i < 100000; i++) total += ring(i)
console.log(total, rssKb() - before < 48 * 1024)
