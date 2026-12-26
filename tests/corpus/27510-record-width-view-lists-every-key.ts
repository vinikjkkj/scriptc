import { inspect } from 'node:util'
// A record read through a narrower type is the same object: every listing shows all of its own keys, in the order they were written.
interface Wide { z: string; a: number; extra: string }
interface Narrow { a: number }
const store = new Map<string, Wide>()
store.set('k', { z: 'zed', a: 1, extra: 'x' })
function read(k: string): Narrow | null {
    const r = store.get(k)
    if (!r) return null
    return r
}
const n = read('k')!
console.log(JSON.stringify(n))
console.log(Object.keys(n).join(','))
console.log(Object.values(n).join(','))
console.log(JSON.stringify(Object.entries(n)))
let keys = ''
for (const k in n) keys += k + ';'
console.log(keys)
console.log(JSON.stringify({ ...n }))
const { a, ...rest } = n
console.log(a, JSON.stringify(rest))
console.log('extra' in n, 'z' in n)
console.log(Object.hasOwn(n, 'extra'))
console.log(inspect(n))
console.log(JSON.stringify(structuredClone(n)))
const u: unknown = n
console.log(JSON.stringify(u))
const show = (v: Narrow): string => JSON.stringify(v)
console.log(show(store.get('k')!))
