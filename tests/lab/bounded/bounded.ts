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

interface Rec {
  id: number
}

const timed = process.env.TIMED === '1'
let evicted = 0

function insert(form: string, map: Map<string, Rec>, i: number, cap: number): void {
  const key = 'k' + i
  const rec: Rec = { id: i }
  if (form === 'helper') {
    setBoundedMapEntry(map, key, rec, cap, (k, v) => {
      evicted += v.id >= 0 ? 1 : 0
    })
    return
  }
  map.delete(key)
  map.set(key, rec)
  if (map.size <= cap) return
  if (form === 'keys') {
    const first = map.keys().next().value
    if (first !== undefined) map.delete(first)
  } else {
    for (const k of map.keys()) {
      map.delete(k)
      break
    }
  }
  evicted += 1
}

// A queue that only ever inserts at the tail and evicts at the head: resident memory has to stay flat.
function churn(form: string): void {
  const map = new Map<string, Rec>()
  const set = new Set<number>()
  for (let i = 0; i < 1000000; i += 1) {
    if (form === 'set') {
      set.add(i)
      if (set.size > 1000) {
        const first = set.values().next().value
        if (first !== undefined) set.delete(first)
      }
    } else insert(form, map, i, 1000)
  }
  console.log('churn', form, map.size + set.size)
}

const churned = process.env.CHURN ?? ''
const forms: string[] = churned === '' ? ['helper', 'keys', 'forof'] : []
if (churned !== '') churn(churned)
const caps: number[] = [1000, 10000, 100000]
for (const form of forms) {
  for (const cap of caps) {
    const map = new Map<string, Rec>()
    evicted = 0
    let i = 0
    while (i < cap) insert(form, map, i++, cap)
    if (!timed) {
      while (i < cap + 300) insert(form, map, i++, cap)
      let first = ''
      for (const k of map.keys()) {
        first = k
        break
      }
      console.log(form, cap, map.size, evicted, first)
      continue
    }
    const t0 = performance.now()
    let ms = 0
    let n = 0
    while (ms < 1000 && n < 400000) {
      for (let j = 0; j < 100; j += 1) insert(form, map, i++, cap)
      n += 100
      ms = performance.now() - t0
    }
    console.log('BOUND', form, cap, 'ns_per_insert', Math.round((ms * 1e6) / n), 'inserts', n, 'evicted', evicted)
  }
}
