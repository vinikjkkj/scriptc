interface Narrow { readonly pool: { open: boolean } }
interface Box<T> { item: T | null }
interface Wide { pool: { open: boolean }; box: Box<Narrow>; destroy(): string }
function probe(value: unknown): string {
  const d = value as { destroy?: () => string } | undefined
  return d && typeof d.destroy === "function" ? d.destroy() : "no destroy"
}
const source: Wide = { pool: { open: true }, box: { item: null }, destroy: () => "destroyed" }
const n: Narrow = source
source.box.item = n
console.log(n.pool.open)
console.log(probe(n))
