interface NarrowS { readonly get?: (id: string) => string }
interface Narrow { readonly stores: NarrowS; readonly name: string }
interface Stores { get: (id: string) => string; extra: () => number }
interface Wide { stores: Stores; name: string; blob: number[]; held: Narrow[]; destroy: () => string }
function probe(value: unknown): number { return typeof (value as { destroy?: () => string }).destroy === "function" ? 1 : 0 }
function ringSelf(i: number): number {
  const w: Wide = { stores: { get: (id) => i + id, extra: () => i }, name: "n" + i, blob: new Array<number>(64).fill(i), held: [], destroy: () => "d" }
  w.held.push(w)
  return w.held[0]!.stores.get!("x").length + probe(w.held[0]!)
}
function ringClosure(i: number): number {
  const holder: Narrow[] = []
  const w: Wide = { stores: { get: (id) => i + id, extra: () => i }, name: "c" + i, blob: new Array<number>(64).fill(i), held: [], destroy: () => "d" + holder.length }
  const v: Narrow = w
  holder.push(v)
  return holder[0]!.stores.get!("y").length + probe(holder[0]!)
}
let total = 0
for (let i = 0; i < 2000; i++) total += ringSelf(i) + ringClosure(i)
const before = process.memoryUsage().rss
for (let i = 0; i < 100000; i++) total += ringSelf(i) + ringClosure(i)
console.log(total, process.memoryUsage().rss - before < 48 * 1024 * 1024)
