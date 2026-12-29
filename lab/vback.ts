// A view goes into unknown and comes back by assertion as a second record type: is the object's own member still there?
type Small = { readonly stores: { readonly a: () => string }; readonly caches: { readonly c: () => number } }
type Loose = { readonly stores: { readonly a?: () => string }; readonly caches: { readonly c?: () => number } }
function find(value: unknown): string {
  return typeof value === 'object' && value !== null && 'destroy' in value && typeof (value as { destroy: unknown }).destroy === 'function'
    ? 'destroy'
    : 'none'
}
function main(): void {
  const backend = { stores: { a: (): string => 's' }, caches: { c: (): number => 1 }, destroy: (): void => console.log('destroyed') }
  const small: Small = backend
  const hidden: unknown = small
  console.log('hidden', find(hidden))
  const loose = hidden as Loose
  console.log('loose', loose.stores.a?.(), loose.caches.c?.())
  console.log('back', find(loose))
  const again: unknown = loose
  console.log('again', find(again))
  const set = new Set([loose])
  for (const item of set) console.log('set', find(item))
  if (find(again) === 'destroy') (again as { destroy: () => void }).destroy()
}
main()
