// A record view its source holds (directly, or through a closure of the source) is a ring the cycle collector must see.
interface Stores { get: (id: string) => string }
interface Narrow { readonly stores: Stores; readonly name: string }
interface Wide { stores: Stores; name: string; blob: number[]; held: Narrow[]; destroy: () => string }
function ringSelf(i: number): number {
  const w: Wide = { stores: { get: (id) => i + id }, name: "n" + i, blob: new Array<number>(64).fill(i), held: [], destroy: () => "d" }
  w.held.push(w)
  return w.held[0]!.stores.get("x").length + w.held[0]!.name.length
}
function ringClosure(i: number): number {
  const holder: Narrow[] = []
  const w: Wide = { stores: { get: (id) => i + id }, name: "c" + i, blob: new Array<number>(64).fill(i), held: [], destroy: () => "d" + holder.length }
  const v: Narrow = w
  holder.push(v)
  return holder[0]!.stores.get("y").length + holder[0]!.name.length
}
let total = 0
for (let i = 0; i < 2000; i++) total += ringSelf(i) + ringClosure(i)
console.log(total)
