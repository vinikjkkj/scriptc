interface Narrow { readonly pool: { open: boolean } }

interface Wide { pool: { open: boolean }; seen: Set<Narrow>; destroy(): string }
function probe(value: unknown): string {
  const d = value as { destroy?: () => string } | undefined
  return d && typeof d.destroy === "function" ? d.destroy() : "no destroy"
}
const source: Wide = { pool: { open: true }, seen: new Set<Narrow>(), destroy: () => "destroyed" }
const n: Narrow = source
source.seen.add(n)
console.log(n.pool.open)
console.log(probe(n))
