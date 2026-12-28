interface Narrow { readonly pool: { open: boolean } }
class Holder { held: Narrow[] = [] }
interface Wide { pool: { open: boolean }; holder: Holder; destroy(): string }
function probe(value: unknown): string {
  const d = value as { destroy?: () => string } | undefined
  return d && typeof d.destroy === "function" ? d.destroy() : "no destroy"
}
const source: Wide = { pool: { open: true }, holder: new Holder(), destroy: () => "destroyed" }
const n: Narrow = source
source.holder.held.push(n)
console.log(n.pool.open)
console.log(probe(n))
