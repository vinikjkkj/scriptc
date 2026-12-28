interface Auth { load(): string }
interface Retry { clear(): string }
type AnyBackend = {
  readonly stores: { readonly auth: (id: string) => AuthImpl; readonly signal: (id: string) => AuthImpl }
  readonly caches: { readonly retry: (id: string) => RetryImpl }
}
type BackendMap = Readonly<Record<string, AnyBackend>>
class AuthImpl implements Auth {
  private readonly id: string
  constructor(id: string) { this.id = id }
  load(): string { return "auth " + this.id }
  extra(): number { return 1 }
}
class RetryImpl implements Retry {
  clear(): string { return "cleared" }
}
interface MysqlResult {
  readonly stores: { readonly auth: (id: string) => AuthImpl; readonly signal: (id: string) => AuthImpl }
  readonly caches: { readonly retry: (id: string) => RetryImpl }
  destroy(): string
}
function createMysql(): MysqlResult {
  return {
    stores: { auth: (id) => new AuthImpl(id), signal: (id) => new AuthImpl(id) },
    caches: { retry: () => new RetryImpl() },
    destroy() { return "destroyed" },
  }
}
interface Destroyable { destroy: () => string }
function hasDestroy(value: unknown): value is Destroyable {
  return !!value && typeof value === "object" && "destroy" in value && typeof (value as Destroyable).destroy === "function"
}
function destroyIfSupported(value: unknown): string {
  return hasDestroy(value) ? value.destroy() : "no destroy"
}
interface Options<T> { readonly backends?: T }
function createStore<T extends BackendMap>(options: Options<T>): () => void
function createStore(options: Options<BackendMap>): () => void {
  const backends: BackendMap = options.backends ?? {}
  return () => {
    console.log(backends["mysql"]!.stores.auth("s").load(), Object.keys(backends["mysql"]!).join())
    const unique = new Set(Object.values(backends))
    console.log("unique", unique.size)
    for (const b of unique) console.log(destroyIfSupported(b))
  }
}
const mysql = createMysql()
createStore({ backends: { mysql, cache: mysql } })()
