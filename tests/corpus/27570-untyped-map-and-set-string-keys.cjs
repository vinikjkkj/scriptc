'use strict'
// An untyped Map and Set keyed by strings of every length around the eight byte step, beside other key kinds; order, lookups and deletes.
const m = new Map()
const s = new Set(['__proto__', 'constructor', 'prototype'])
const box = [m, s, 1]
const keys = []
for (let n = 0; n <= 40; n++) keys.push('k'.repeat(n), 'abcdefgh'.repeat(6).slice(0, n))
keys.push('a\u0000', 'a', '\u0000', '1', 1, -0, 0, NaN, true, 'true', null, 'null', undefined, 'undefined', 10n, '10')
function fill(map, set) {
  for (let i = 0; i < keys.length; i++) {
    map.set(keys[i], i)
    set.add(keys[i])
  }
}
function read(map, set) {
  const out = []
  for (const k of keys) out.push(map.get(k) + (set.has(k) ? '+' : '-') + (map.has(k + 'x') ? '!' : ''))
  return out.join(' ')
}
fill(box[0], box[1])
console.log(box[0].size, box[1].size)
console.log(read(box[0], box[1]))
function drop(map, set) {
  for (let i = 0; i < keys.length; i += 3) {
    map.delete(keys[i])
    set.delete(keys[i])
  }
}
drop(box[0], box[1])
console.log(box[0].size, box[1].size)
console.log(read(box[0], box[1]))
console.log([...box[1]].slice(0, 12).map((k) => JSON.stringify(k)).join(','))
