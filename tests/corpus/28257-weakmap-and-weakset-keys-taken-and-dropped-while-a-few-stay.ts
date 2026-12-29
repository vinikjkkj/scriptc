// A WeakMap and a WeakSet take and lose tens of thousands of keys while a few stay: after their tables have been rebuilt many times, every
// kept key still answers its own value, a dropped one is absent, and a key set again answers the new value.
interface Key { id: number }
const keys: Key[] = []
for (let i = 0; i < 5000; i++) keys.push({ id: i })
const map = new WeakMap<Key, number>()
const set = new WeakSet<Key>()
for (let i = 0; i < keys.length; i += 997) {
  map.set(keys[i]!, i)
  set.add(keys[i]!)
}
const byBytes = new WeakMap<Uint8Array, number>()
const keptBytes: Uint8Array[] = []
for (let i = 0; i < 6; i++) {
  const k = new Uint8Array(8)
  keptBytes.push(k)
  byBytes.set(k, i)
}
for (let pass = 0; pass < 4; pass++) {
  let seen = 0
  for (let i = 0; i < 5000; i++) {
    const dies = new Uint8Array(8)
    if (byBytes.get(dies) === undefined) seen++
    byBytes.set(dies, i)
  }
  let bytesHeld = 0
  for (let i = 0; i < keptBytes.length; i++) if (byBytes.get(keptBytes[i]!) === i) bytesHeld++
  console.log(pass, seen, bytesHeld)
  let added = 0
  let gone = 0
  for (let i = 0; i < keys.length; i++) {
    if (i % 997 === 0) continue
    const k = keys[i]!
    map.set(k, i + pass)
    set.add(k)
    if (map.get(k) === i + pass && set.has(k)) added++
    if (map.delete(k) && set.delete(k) && !map.has(k) && !set.has(k) && map.get(k) === undefined) gone++
    const short: Key = { id: -i }
    map.set(short, i)
    set.add(short)
  }
  let held = 0
  for (let i = 0; i < keys.length; i += 997) if (map.get(keys[i]!) === i + pass * 10 && set.has(keys[i]!)) held++
  console.log(pass, added, gone, held)
  for (let i = 0; i < keys.length; i += 997) map.set(keys[i]!, i + (pass + 1) * 10)
}
