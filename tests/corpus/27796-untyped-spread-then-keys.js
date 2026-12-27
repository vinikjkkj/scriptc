// @ts-nocheck
// `{...x, k: v}` on the untyped path: the trailing members are stored into the copy itself.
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

const base = { value: src[1], type: src[0], length: v, 3: v }
show({ ...base, type: val('t'), unsigned: v })
show({ ...base, extra: val('e'), value: val('v'), extra: val('again') })
show({ first: v, ...base, last: v })
show({ ...base, a: v, ...{ a: src[0], b: v }, b: val('b') })
show({ ...base, 1: v, 0: v, zz: v })
show({ ...base })
console.log(JSON.stringify(base), calls.join(' '))

let reads = 0
const lazy = {
  get g() {
    reads++
    calls.push('get')
    return src[0]
  },
  plain: v
}
calls = []
const copied = { ...lazy, after: val('after'), g: val('over') }
show(copied)
console.log(reads, calls.join(' '))
copied.g = 'written'
console.log(copied.g, reads)

function boom() {
  throw new Error('value threw')
}
calls = []
try {
  show({ ...base, p: val('p'), q: boom(), r: val('never') })
} catch (e) {
  console.log(e.message, calls.join(' '))
}

for (const nothing of [null, undefined, src[1], src[0]]) show({ ...nothing, kept: v })

const proto = { inherited: src[0] }
const withProto = { ...base, __proto__: proto }
console.log(Object.keys(withProto).join(','), withProto.inherited)

const target = {
  set s(x) {
    calls.push('setter ' + x)
  }
}
calls = []
Object.assign(target, { s: src[0] })
show(Object.assign({ ...base }, { added: v }))
console.log(calls.join(' '))
