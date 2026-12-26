// String keys of every length class through Map and Set: insert, grow (rehash), overwrite, delete, reinsert, iterate.
const keys: string[] = []
const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789@.:-"
for (let n = 0; n <= 70; n++) {
  let a = ""
  for (let i = 0; i < n; i++) a += alphabet[(i * 7 + n) % alphabet.length]
  keys.push(a)
  if (n > 0) {
    keys.push(a.slice(0, n - 1) + "~")
    keys.push("~" + a.slice(1))
  }
}
// keys that differ only by trailing NULs or only in one middle byte, and multi-byte text
keys.push("a\0", "a\0\0", "\0", "\0\0", "\0\0\0\0\0\0\0\0", "\0\0\0\0\0\0\0\0\0")
keys.push("abcdefgh\0", "abcdefghijklmnop", "abcdefghijklmnoq", "abcdefghXjklmnop")
keys.push("é", "éé", "日本語のキー", "😀", "😀😀", "ünïcödé-ünïcödé-ünïcödé")
const m = new Map<string, number>()
const s = new Set<string>()
for (let i = 0; i < keys.length; i++) {
  m.set(keys[i]!, i)
  s.add(keys[i]!)
}
console.log(keys.length, m.size, s.size)
let found = 0
let sum = 0
for (let i = 0; i < keys.length; i++) {
  const k = keys[i]!
  // a fresh copy of the same bytes, so the lookup cannot succeed by identity
  const copy = ("_" + k).slice(1)
  if (m.has(copy) && s.has(copy)) found++
  sum += m.get(copy) ?? -1000000
  if (m.has(copy + "?") || s.has("?" + copy)) console.log("phantom", i)
}
console.log(found, sum)
for (let i = 0; i < keys.length; i += 3) {
  m.delete(keys[i]!)
  s.delete(keys[i]!)
}
console.log(m.size, s.size)
for (let i = 0; i < keys.length; i += 6) m.set(keys[i]!, -i)
for (let i = 0; i < 2000; i++) m.set("grow-" + i, i)
let left = 0
for (let i = 0; i < keys.length; i++) left += m.get(keys[i]!) ?? 0
console.log(m.size, left, m.get("grow-1999"), m.get("grow-2000"))
let order = 0
let at = 0
for (const k of m.keys()) {
  at++
  order = (order * 31 + k.length + at) % 1000003
}
console.log(order, [...s].slice(0, 12).join("|"))
