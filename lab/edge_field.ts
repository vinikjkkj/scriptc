interface Narrow { readonly pool: { open: boolean } }
interface Wide { pool: { open: boolean }; extra: string; destroy(): string }
function make(): Wide {
  const pool = { open: true }
  return { pool, extra: "x", destroy() { return "destroyed" } }
}
function probe(value: unknown): string {
  const d = value as { destroy?: () => string } | undefined
  if (!d || typeof d.destroy !== "function") return "no destroy"
  return d.destroy()
}
function show(b: Narrow, source: Wide): void {
  console.log(Object.keys(b).join(), b.pool.open)
  source.pool = { open: false }
  console.log("swap seen", !b.pool.open)
  console.log(probe(b))
}
const source = make()
const holder: { readonly store: Narrow } = { store: source }
show(holder.store, source)
