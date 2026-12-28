interface AuthStore { load(): number; destroy?(): Promise<void> }
interface MsgStore { get(k: string): string }
interface Contracts { auth: AuthStore; messages: MsgStore }
type Domain = keyof Contracts
type AnyBackend = {
  readonly stores: { readonly [K in Domain]?: (id: string) => Contracts[K] }
  readonly caches: { readonly retry?: (id: string) => number }
}
class AuthSql implements AuthStore {
  private n = 0
  readonly id: string
  constructor(id: string) { this.id = id }
  load(): number { return ++this.n }
}
class MsgSql implements MsgStore {
  private readonly id: string
  constructor(id: string) { this.id = id }
  get(k: string): string { return this.id + ':' + k }
}
interface SqlResult {
  pool: { open: boolean }
  stores: { auth: (id: string) => AuthSql; messages: (id: string) => MsgSql }
  caches: { retry: (id: string) => number }
  destroy(): Promise<void>
  startCleanup(id: string): void
}
function createSql(): SqlResult {
  const pool = { open: true }
  return {
    pool,
    stores: { auth: (id) => new AuthSql(id), messages: (id) => new MsgSql(id) },
    caches: { retry: (_id) => 7 },
    async destroy() { pool.open = false; console.log('pool.end') },
    startCleanup(id) { console.log('cleanup ' + id) }
  }
}
function resolveStore<T>(backends: Readonly<Record<string, AnyBackend>>, provider: string, domain: string, kind: 'stores' | 'caches'): T {
  const backend = backends[provider]
  if (!backend) throw new Error('unknown backend')
  const factory = (backend[kind] as unknown as Record<string, (id: string) => T>)[domain]
  if (!factory) throw new Error('missing')
  return factory('s1')
}
async function destroyIfSupported(value: unknown): Promise<void> {
  const d = value as { destroy?: () => Promise<void> } | undefined
  if (!d || typeof d.destroy !== 'function') { console.log('no destroy: skipped'); return }
  await d.destroy()
}
function createStore(options: { backends: Readonly<Record<string, AnyBackend>> }) {
  const backends = options.backends
  return {
    retry: () => resolveStore<number>(backends, 'sql', 'retry', 'caches'),
    check(): void {
      const b = backends['sql']!
      console.log(b.stores.auth === b.stores.auth, b.stores === b.stores, typeof b.stores.messages)
      console.log(Object.keys(b).join(), Object.keys(b.stores).join())
    },
    async destroy(): Promise<void> {
      const unique = new Set(Object.values(backends))
      await Promise.all(Array.from(unique, (b) => destroyIfSupported(b)))
    }
  }
}
async function main() {
  const backend = createSql()
  const store = createStore({ backends: { sql: backend } })
  console.log(store.retry())
  store.check()
  await store.destroy()
  console.log(backend.pool.open)
  backend.stores.messages = (_id) => new MsgSql('swapped')
}
main()
