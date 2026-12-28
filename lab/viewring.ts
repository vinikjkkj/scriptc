import { readFileSync } from "node:fs"
interface NarrowS { readonly get?: (id: string) => string }
interface Narrow { readonly stores: NarrowS; readonly name: string }
interface Stores { get: (id: string) => string; extra: () => number }
interface Wide { stores: Stores; name: string; blob: number[]; held: (() => number)[]; destroy: () => string }
function ringSelf(i: number): number {
  const w: Wide = { stores: { get: (id) => i + id, extra: () => i }, name: "n" + i, blob: new Array<number>(64).fill(i), held: [], destroy: () => "d" }
  const v: Narrow = w
  w.held.push(() => v.name.length)
  return w.held[0]!() + v.stores.get!("x").length
}
function ringClosure(i: number): number {
  const holder: Narrow[] = []
  const w: Wide = { stores: { get: (id) => i + id, extra: () => i }, name: "c" + i, blob: new Array<number>(64).fill(i), held: [], destroy: () => "d" + holder.length }
  const v: Narrow = w
  holder.push(v)
  return holder[0]!.stores.get!("y").length
}
let total = 0
for (let i = 0; i < 2000; i++) total += ringSelf(i) + ringClosure(i)
function rssKb(): number { return Number(readFileSync("/proc/self/status", "utf8").split("VmRSS:")[1]!.trim().split(" ")[0]) }
const before = rssKb()
for (let i = 0; i < 100000; i++) total += ringSelf(i) + ringClosure(i)
console.log(total, rssKb() - before < 48 * 1024)
