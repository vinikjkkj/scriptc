import { readFileSync } from "node:fs"
interface NarrowS { readonly get?: (id: string) => string }
interface Narrow { readonly stores: NarrowS; readonly name: string }
interface Wide { stores: { get: (id: string) => string; extra: () => number }; name: string; blob: number[]; destroy(): string }
function make(i: number): Wide {
  return { stores: { get: (id) => i + id, extra: () => i }, name: "n" + i, blob: new Array<number>(64).fill(i), destroy: () => "d" + i }
}
function probe(value: unknown): number { return typeof (value as { destroy?: () => string }).destroy === "function" ? 1 : 0 }
function use(i: number): number {
  const w = make(i)
  const v: Narrow = w
  const again: Narrow = w
  let n = v.stores.get!("x").length + again.name.length + probe(v)
  w.stores = make(i + 1).stores
  n += v.stores.get!("y").length + (v === again ? 1 : 0)
  return n
}
let total = 0
for (let i = 0; i < 2000; i++) total += use(i)
function rssKb(): number { return Number(readFileSync("/proc/self/status", "utf8").split("VmRSS:")[1]!.trim().split(" ")[0]) }
const before = rssKb()
for (let i = 0; i < 100000; i++) total += use(i)
console.log(total, rssKb() - before < 48 * 1024)
