// @ts-nocheck
// Object literals with constant keys on the untyped path: distinct keys are appended, repeated ones still overwrite in place.
const src = ['x', 1]
const v = src[1]
let calls = []
function val(name) {
  calls.push(name)
  return src[0] + name
}
function show(o) {
  console.log(JSON.stringify(o), Object.keys(o).join(','))
}

show({ a: val('a'), b: v, c: null, d: undefined, e: val('e') })
show({ a: val('1'), b: v, a: val('2'), c: v, b: val('3') })
show({ zz: v, 10: val('ten'), 2: val('two'), aa: v, 0: v, '-1': v, '01': v })
show({ '': v, ' ': v, 'é': v, 'a.b': v, toString: src[1], valueOf: src[1], constructor: v })
console.log(calls.join(' '))

const proto = { inherited: src[0] }
const p = { __proto__: proto, own: v }
console.log(Object.keys(p).join(','), p.inherited)
const q = { ['__proto__']: src[1], own: v }
console.log(Object.keys(q).join(','), JSON.stringify(q))

calls = []
function boom() {
  throw new Error('value threw')
}
try {
  show({ a: val('first'), b: boom(), c: val('never') })
} catch (e) {
  console.log(e.message, calls.join(' '))
}

const o = { k1: v, k2: v, k3: v, k4: v, k5: v, k6: v, k7: v, k8: v, k9: v, k10: v, k11: v, k12: v, k13: v, k14: v, k15: v, k16: v, k17: v, k18: v, k19: v, k20: v }
o.later = src[0]
o.k3 = 'again'
delete o.k1
o.k1 = 'back'
Object.defineProperty(o, 'k2', { enumerable: false, value: 'hidden', writable: true, configurable: true })
show(o)
console.log(o.k2, o.k20, 'k19' in o, 'nope' in o)

const m = { n: v, method() { return this.n }, get g() { return this.n + 1 } }
console.log(m.method(), m.g)

const rows = []
for (let i = 0; i < 3; i++) rows.push({ value: src[i % 2], type: i, length: v, writer: val, unsigned: false, isNull: i === 2 })
console.log(rows.map((r) => Object.keys(r).join('|') + ' ' + r.type + ' ' + r.isNull).join(';'))
