interface Narrow { readonly pool: { open: boolean } }

interface Wide { pool: { open: boolean }; self: unknown; meta: { back: unknown }; destroy(): string }
function probe(value: unknown): string {
  const d = value as { destroy?: () => string } | undefined
  return d && typeof d.destroy === "function" ? d.destroy() : "no destroy"
}
const source: Wide = { pool: { open: true }, self: undefined, meta: { back: undefined }, destroy: () => "destroyed" }
const n: Narrow = source
source.self = source
source.meta.back = source
console.log(n.pool.open)
console.log(probe(n))
