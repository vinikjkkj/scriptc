interface Narrow { readonly pool: { open: boolean } }
interface Wide { pool: { open: boolean }; extra: string; destroy(): string }
function make(): Wide {
  const pool = { open: true }
  return { pool, extra: "x", destroy() { return "destroyed" } }
}
function show(b: Narrow, other: Narrow, source: Wide): void {
  console.log(Object.keys(b).join(), b.pool.open)
  console.log("same", b === other, new Set<Narrow>([b, other]).size)
  source.pool = { open: false }
  console.log("swap seen", !b.pool.open)
}
function narrow(w: Wide): Narrow {
  return w
}
const source = make()
show(narrow(source), narrow(source), source)
