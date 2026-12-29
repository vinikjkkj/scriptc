// The same, then the value read back is converted into a third record type: does the member survive that copy?
type Small = { readonly stores: { readonly a: () => string }; readonly caches: { readonly c: () => number } }
type Loose = { readonly stores: { readonly a?: () => string }; readonly caches: { readonly c?: () => number } }
type Third = { readonly stores: { readonly a?: () => string; readonly d?: () => string }; readonly caches: { readonly c?: () => number; readonly d?: () => number } }
function find(value: unknown): string {
  return typeof value === 'object' && value !== null && 'destroy' in value && typeof (value as { destroy: unknown }).destroy === 'function'
    ? 'destroy'
    : 'none'
}
function main(): void {
  const backend = { stores: { a: (): string => 's' }, caches: { c: (): number => 1 }, destroy: (): void => {} }
  const small: Small = backend
  const hidden: unknown = small
  const loose = hidden as Loose
  const third: Third = loose
  console.log('third', find(third))
  const bySet: Record<string, Third> = { x: loose }
  for (const item of new Set(Object.values(bySet))) console.log('set', find(item))
}
main()
