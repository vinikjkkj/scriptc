// A WeakMap takes and loses tens of thousands of keys while a few stay: after its table has been rebuilt many times, every kept key still
// answers its own value, a deleted one is absent, and keys that die without a delete disturb none of them.
interface Key { id: number }
const keys: Key[] = []
for (let i = 0; i < 5000; i++) keys.push({ id: i })
const map = new WeakMap<Key, number>()
for (let i = 0; i < keys.length; i += 997) map.set(keys[i]!, i)
for (let pass = 0; pass < 4; pass++) {
  let added = 0
  let gone = 0
  for (let i = 0; i < keys.length; i++) {
    if (i % 997 === 0) continue
    const k = keys[i]!
    map.set(k, i + pass)
    if (map.get(k) === i + pass) added++
    if (map.delete(k) && !map.has(k) && map.get(k) === undefined) gone++
    const short: Key = { id: -i }
    map.set(short, i)
  }
  let held = 0
  for (let i = 0; i < keys.length; i += 997) if (map.get(keys[i]!) === i + pass * 10) held++
  console.log(pass, added, gone, held)
  for (let i = 0; i < keys.length; i += 997) map.set(keys[i]!, i + (pass + 1) * 10)
}
