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
const box = new Box()
class K { constructor(src) { this.p = {}; this.p = src.o } }
const k = new K(box)
console.log(k.p.a, k.p.b); box.o.a = 5; console.log('alias', k.p.a)
