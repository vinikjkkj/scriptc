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
class K { constructor() { this.o = {}; fill(this.o, { a: 1, b: 'x' }) }
  get() { return this.o } }
function f() { const k = new K(); const o = k.get(); console.log(o.a, o.b); k.o.a = 5; console.log('alias', o.a) }
f()
