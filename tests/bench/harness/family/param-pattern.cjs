function fill(target, source) {
  for (const key in source) target[key] = source[key]
  return target
}
class Box {
  constructor() {
    this.o = {}
    fill(this.o, { a: 1, b: 'x', n: { c: 2 } })
  }
}
class K { constructor() { this.o = {}; fill(this.o, { a: 1, b: 'x' }) } }
function f({ o }) { console.log(o.a, o.b); o.a = 9 }
const k = new K()
f(k)
console.log('alias', k.o.a)
