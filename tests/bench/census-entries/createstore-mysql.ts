// Controls for the view census: a view (X) of one object, converted again (X2), then written.
type Stores = { a: () => string }
type Odd = { stores: Stores; n: number | string }
type Seen = { stores: Stores; n: number }
type Back = { stores: Stores; caches: { c: () => number; extra: number }; back: () => void }
type Back2 = { stores: Stores; caches: { c: () => number; extra: number; d?: number; e?: number; g?: number }; back: () => void }
type NoBack = { stores: Stores; caches: { c: () => number; extra: number }; noback: () => void }
type NoBack2 = { stores: Stores; caches: { c: () => number }; noback: () => void }
type Keyed = { stores: Stores; caches: { c: () => number; extra: number }; keyed: () => void }
type Keyed2 = { stores: Stores; caches: { c: () => number }; keyed: () => void }
type Passed = { stores: Stores; caches: { c: () => number; extra: number }; passed: () => void }
type Passed2 = { stores: Stores; caches: { c: () => number }; passed: () => void }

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

function writeKey(target: Keyed2, key: 'caches' | 'stores'): void {
    if (key === 'caches') target[key] = { c: (): number => 3 }
}

function main(): void {
    const seen: Seen = source
    const odd: Odd = seen
    console.log('odd', odd.n)
    const v1: Back = source
    const b1: Back2 = v1
    b1.caches = { c: (): number => 2, extra: 2 }
    console.log('back', b1.caches.c())
    const v2: NoBack = source
    const b2: NoBack2 = v2
    b2.caches = { c: (): number => 4 }
    console.log('noback', b2.caches.c())
    const v3: Keyed = source
    const b3: Keyed2 = v3
    writeKey(b3, 'caches')
    console.log('keyed', b3.caches.c())
    const v4: Passed = source
    const b4: Passed2 = v4
    const writers: ((target: Passed2) => void)[] = [(target) => { target.caches = { c: (): number => 5 } }]
    for (const writer of writers) writer(b4)
    console.log('passed', b4.caches.c())
}
main()
