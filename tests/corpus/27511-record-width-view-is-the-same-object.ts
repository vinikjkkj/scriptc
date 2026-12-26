// A record read through a narrower type is the same object: writes, identity and the way back all reach it.
interface Wide { a: number; extra: string }
interface Narrow { a: number }
const w: Wide = { a: 1, extra: 'x' }
const narrowOf = (v: Wide | null): Narrow => {
    if (!v) return { a: 0 }
    return v
}
const n = narrowOf(w)
n.a = 5
console.log('write through narrow', w.a)
w.a = 9
console.log('write through wide', n.a)
w.extra = 'y'
console.log('wide after', w.extra, w.a)
console.log('identity', n === narrowOf(w))
const seen = new Set<Narrow>()
seen.add(n)
seen.add(narrowOf(w))
console.log('set size', seen.size)
const born: Narrow = { a: 2 }
console.log('narrow born', JSON.stringify(born), Object.keys(born).join(','))
const list: Wide[] = [w]
const view: Narrow[] = list
list.push({ a: 3, extra: 'q' })
console.log('array length', view.length)
view.push({ a: 4 })
console.log('array length', list.length)
const store = new Map<string, Wide>()
store.set('k', { a: 1, extra: 'x' })
const read = (k: string): Narrow | null => {
    const r = store.get(k)
    if (!r) return null
    return r
}
const got = read('k')!
got.a = 7
console.log('stored after write through the narrow read', store.get('k')!.a)
store.get('k')!.a = 8
console.log('narrow read after write through the store', got.a)
