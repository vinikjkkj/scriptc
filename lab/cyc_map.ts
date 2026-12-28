interface Narrow { readonly pool: { open: boolean } }

interface Wide { pool: { open: boolean }; byName: Map<string, Narrow>; destroy(): string }
function probe(value: unknown): string {
  const d = value as { destroy?: () => string } | undefined
  return d && typeof d.destroy === "function" ? d.destroy() : "no destroy"
}
const source: Wide = { pool: { open: true }, byName: new Map<string, Narrow>(), destroy: () => "destroyed" }
const n: Narrow = source
source.byName.set("a", n)
console.log(n.pool.open)
console.log(probe(n))
