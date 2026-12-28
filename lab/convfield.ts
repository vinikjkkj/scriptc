interface NarrowS { readonly get?: (id: string) => string }
interface Narrow { readonly stores: NarrowS; readonly n: number }
interface WideS { get: (id: string) => string; extra: () => number }
interface Wide { stores: WideS; n: number; destroy(): string }
function make(tag: string): Wide {
  return { stores: { get: (id) => tag + id, extra: () => 1 }, n: 1, destroy() { return "destroyed " + tag } }
}
function probe(value: unknown): string {
  const d = value as { destroy?: () => string } | undefined
  return d && typeof d.destroy === "function" ? d.destroy() : "no destroy"
}
const source = make("a")
const v: Narrow = source
console.log(v.stores.get!("1"), v.n, Object.keys(v).join())
console.log(v.stores.get!("2"))
source.stores = make("b").stores
source.n = 2
console.log("after swap", v.stores.get!("3"), v.n)
source.stores = make("c").stores
source.stores = make("d").stores
console.log("after two swaps", v.stores.get!("4"), Object.keys(v.stores).join().length > 0)
console.log(probe(v))
