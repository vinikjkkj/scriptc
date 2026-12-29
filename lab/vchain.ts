// A record seen through one type, then through a second one whose nested records differ: is the member only the object has still there?
type Small = { readonly stores: { readonly a: () => string }; readonly caches: { readonly c: () => number } }
type Loose = { readonly stores: { readonly a: () => string; readonly d?: number }; readonly caches: { readonly c: () => number; readonly d?: number } }
function find(value: unknown): string {
  return typeof value === 'object' && value !== null && 'destroy' in value && typeof (value as { destroy: unknown }).destroy === 'function'
    ? 'destroy'
    : 'none'
}
function open(backends?: Record<string, Loose>): void {
  const all: Record<string, Loose> = backends ?? {}
  for (const value of Object.values(all)) console.log('map', find(value))
}
function main(): void {
  const backend = { stores: { a: (): string => 's' }, caches: { c: (): number => 1 }, destroy: (): void => {} }
  const small: Small = backend
  console.log('first', find(small))
  const loose: Loose = small
  console.log('second', find(loose))
  const bySmall: Record<string, Small> = { x: backend }
  open(bySmall)
}
main()
