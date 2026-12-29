// Controls for the view census: one pair that cannot be planned, and four writes that reach a converted field.
type Stores = { a: () => string }
type Caches = { c: () => number }
type Seen = { stores: Stores; caches: Caches; n: number }
type Odd = { stores: Stores; caches: Caches; n: number | string }
type WithBack = { stores: Stores; caches: { c: () => number; extra: number; d?: number }; back: () => void }
type NoBack = { stores: Stores; caches: Caches; noback: () => void }
type Keyed = { stores: Stores; caches: Caches; keyed: () => void }
type Passed = { stores: Stores; caches: Caches; passed: () => void }

const source = {
    stores: { a: (): string => 's' },
    caches: { c: (): number => 1, extra: 1 },
    n: 1,
    back: (): void => {},
    noback: (): void => {},
    keyed: (): void => {},
    passed: (): void => {},
    destroy: (): void => {}
}

function writeKey(target: Keyed, key: 'caches' | 'stores'): void {
    if (key === 'caches') target[key] = { c: (): number => 3 }
}

function main(): void {
    const seen: Seen = source
    const odd: Odd = seen
    console.log('odd', odd.n)
    const withBack: WithBack = source
    const b1: { stores: Stores; caches: { c: () => number; extra: number; d?: number; e?: number }; back: () => void } = withBack
    b1.caches = { c: (): number => 2, extra: 2 }
    console.log('withback', b1.caches.c(), withBack.caches.extra)
    const noBack: NoBack = source
    const b2: { stores: Stores; caches: { c: () => number; f?: number }; noback: () => void } = noBack
    b2.caches = { c: (): number => 4 }
    console.log('noback', b2.caches.c())
    const keyed: Keyed = source
    const b3: { stores: Stores; caches: { c: () => number; g?: number }; keyed: () => void } = keyed
    writeKey(b3, 'caches')
    console.log('keyed', b3.caches.c())
    const passed: Passed = source
    const writers: ((target: Passed) => void)[] = [(target) => { target.caches = { c: (): number => 5 } }]
    for (const writer of writers) writer(passed)
    console.log('passed', passed.caches.c())
}
main()
