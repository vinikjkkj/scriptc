interface Narrow { readonly pool: { open: boolean } }

interface Wide { pool: { open: boolean }; later: Promise<Narrow> | null; destroy(): string }
function probe(value: unknown): string {
  const d = value as { destroy?: () => string } | undefined
  return d && typeof d.destroy === "function" ? d.destroy() : "no destroy"
}
const source: Wide = { pool: { open: true }, later: null, destroy: () => "destroyed" }
const n: Narrow = source
source.later = Promise.resolve(n)
console.log(n.pool.open)
console.log(probe(n))
