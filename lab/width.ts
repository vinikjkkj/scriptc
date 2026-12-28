// no record with methods anywhere: the width differences of the reduced case, on main
interface Narrow { readonly caches: { readonly retry?: (id: string) => number } }
interface Wide { pool: { open: boolean }; caches: { retry: (id: string) => number }; destroy(): Promise<void> }
function make(): Wide {
  const pool = { open: true }
  return { pool, caches: { retry: (_id) => 7 }, async destroy() { pool.open = false; console.log('pool.end') } }
}
async function destroyIfSupported(value: unknown): Promise<void> {
  const d = value as { destroy?: () => Promise<void> } | undefined
  if (!d || typeof d.destroy !== 'function') { console.log('no destroy: skipped'); return }
  await d.destroy()
}
async function run(options: { backends: Readonly<Record<string, Narrow>> }, source: Wide): Promise<void> {
  const b = options.backends['sql']!
  console.log(Object.keys(b).join(), b.caches.retry!('a'))
  source.caches = { retry: (_id) => 9 }
  console.log(b.caches.retry!('a'))
  await Promise.all(Object.values(options.backends).map((v) => destroyIfSupported(v)))
}
async function main() {
  const backend = make()
  await run({ backends: { sql: backend } }, backend)
  console.log(backend.pool.open)
}
main()
