// Where a walk starts has to follow every way an entry can appear: re-add, clear, compaction, a copy, a map used as a queue.
const m = new Map<string, number>()
const s = new Set<string>()
for (let i = 0; i < 64; i += 1) {
  m.set('m' + i, i)
  s.add('s' + i)
}
for (let i = 0; i < 60; i += 1) {
  m.delete('m' + i)
  s.delete('s' + i)
}
console.log(m.keys().next().value, s.values().next().value)
const mc = new Map(m)
const sc = new Set(s)
console.log(mc.keys().next().value, mc.size, sc.values().next().value, sc.size)
m.set('m0', 0)
s.add('s0')
console.log([...m.keys()].join(' '), [...s].join(' '))
for (let i = 60; i < 64; i += 1) {
  m.delete('m' + i)
  s.delete('s' + i)
}
console.log(m.keys().next().value, s.values().next().value)

let order = ''
for (const v of s) {
  order += v + ' '
  s.delete(v)
  if (order.length < 30) s.add(v + 'x')
}
console.log(order, s.size, s.values().next().value)

const queue = new Map<number, string>()
const members = new Set<number>()
let sum = 0
for (let i = 0; i < 200000; i += 1) {
  queue.set(i, 'v' + i)
  members.add(i)
  if (queue.size > 1000) {
    const k = queue.keys().next().value
    if (k !== undefined) queue.delete(k)
    for (const old of members) {
      members.delete(old)
      sum += old % 7
      break
    }
  }
}
console.log(queue.size, members.size, queue.keys().next().value, members.values().next().value, sum)
queue.clear()
members.clear()
queue.set(1, 'a')
members.add(1)
console.log(queue.entries().next().value, members.values().next().value)
