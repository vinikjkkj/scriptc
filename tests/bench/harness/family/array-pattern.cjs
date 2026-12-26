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
function f() { const [o] = [box.o]; console.log(o.a, o.b); box.o.a = 5; console.log('alias', o.a) }
f()
