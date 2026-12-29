// Control for the view census: writes by a key that is any string, directly and inside a function reached only as a value.
type Stores = { a: () => string }
type Keyed = { stores: Stores; caches: { c: () => number; extra: number }; keyed: () => void }
type Keyed2 = { stores: Stores; caches: { c: () => number }; keyed: () => void }
type Passed = { stores: Stores; caches: { c: () => number; extra: number }; passed: () => void }
type Passed2 = { stores: Stores; caches: { c: () => number }; passed: () => void }

const source = {
    stores: { a: (): string => 's' },
    caches: { c: (): number => 1, extra: 1 },
    keyed: (): void => {},
    passed: (): void => {},
    destroy: (): void => {}
}

function keyName(): string {
    return process.argv.length > 99 ? 'stores' : 'caches'
}

function main(): void {
    const v3: Keyed = source
    const b3: Keyed2 = v3
    ;(b3 as unknown as Record<string, unknown>)[keyName()] = { c: (): number => 3 }
    console.log('keyed', b3.caches.c())
    const v4: Passed = source
    const b4: Passed2 = v4
    const writers: ((target: Passed2, key: string) => void)[] = [
        (target, key) => {
            ;(target as unknown as Record<string, unknown>)[key] = { c: (): number => 5 }
        }
    ]
    for (const writer of writers) writer(b4, keyName())
    console.log('passed', b4.caches.c())
}
main()
