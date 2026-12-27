// A fresh iterator stepped once reads the first live entry, and for-of starts there: deletes at the front, re-adds, clears.
interface Rec {
  id: number
}

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number, onEvict?: (key: K, value: V) => void): void {
  map.delete(key)
  map.set(key, value)
  while (map.size > maxEntries) {
    const oldest = map.entries().next().value
    if (!oldest) {
      break
    }
    map.delete(oldest[0])
    onEvict?.(oldest[0], oldest[1])
  }
}

const bounded = new Map<string, Rec>()
const gone: string[] = []
for (let i = 0; i < 40; i += 1) {
  setBoundedMapEntry(bounded, 'k' + i, { id: i }, 8, (k, v) => {
    gone.push(k + ':' + v.id)
  })
  if (i % 5 === 0) setBoundedMapEntry(bounded, 'k' + (i - 3), { id: i }, 8)
}
console.log(gone.join(' '))
console.log([...bounded.keys()].join(' '))

function show(tag: string, m: Map<string, number>, s: Set<string>): void {
  console.log(tag, m.keys().next().value, m.values().next().value, m.keys().next().done, s.values().next().value, s.keys().next().done)
  const pair = m.entries().next().value
  console.log(tag, pair === undefined ? 'none' : pair[0] + '=' + pair[1], m.size, s.size)
}

const m = new Map<string, number>()
const s = new Set<string>()
show('empty', m, s)
for (let i = 0; i < 100; i += 1) {
  m.set('m' + i, i)
  s.add('s' + i)
}
show('full', m, s)
for (let i = 0; i < 70; i += 1) {
  m.delete('m' + i)
  s.delete('s' + i)
  if (i % 17 === 0) show('evict' + i, m, s)
}
// enough appends to compact the dead front away
for (let i = 100; i < 300; i += 1) {
  m.set('m' + i, i)
  s.add('s' + i)
  m.delete('m' + (i - 30))
  s.delete('s' + (i - 30))
  if (i % 47 === 0) show('slide' + i, m, s)
}
show('slid', m, s)
m.clear()
s.clear()
show('cleared', m, s)
m.set('again', 1)
s.add('again')
show('refilled', m, s)

const recs = new Map<number, Rec>()
const lists = new Map<number, number[]>()
const flags = new Map<number, boolean>()
const mixed = new Map<number, string | number>()
console.log(recs.values().next().value, lists.values().next().value, flags.values().next().value, mixed.values().next().value)
for (let i = 0; i < 6; i += 1) {
  recs.set(i, { id: i * 10 })
  lists.set(i, [i, i])
  flags.set(i, i % 2 === 0)
  mixed.set(i, i % 2 === 0 ? 'even' : i)
}
recs.delete(0)
lists.delete(0)
flags.delete(0)
mixed.delete(0)
console.log(recs.values().next().value?.id, lists.values().next().value, flags.values().next().value, mixed.values().next().value)
console.log(recs.keys().next().value, recs.entries().next().value?.[1].id, mixed.entries().next().value)

// live loops over a map evicted from the front
const live = new Map<string, number>()
for (let i = 0; i < 50; i += 1) live.set('e' + i, i)
for (let i = 0; i < 20; i += 1) live.delete('e' + i)
for (const [k, v] of live) {
  console.log('first', k, v)
  break
}
let seen: string[] = []
for (const k of live.keys()) {
  live.delete(k)
  if (seen.length === 0) live.delete('e22')
  if (seen.length === 1) live.set('late', 1)
  seen.push(k)
  if (seen.length === 5) break
}
console.log(seen.join(' '), live.size, live.keys().next().value)
seen = []
for (const k of live.keys()) {
  seen.push(k)
  if (seen.length === 2) {
    live.clear()
    live.set('after', 2)
  }
}
console.log(seen.join(' '), live.size, live.keys().next().value)

const members = new Set<number>()
for (let i = 0; i < 30; i += 1) members.add(i)
for (let i = 0; i < 25; i += 1) members.delete(i)
let order = ''
for (const n of members) {
  order += n + ' '
  members.delete(n)
  if (n === 26) members.add(100)
}
console.log(order, members.size, members.values().next().value)
