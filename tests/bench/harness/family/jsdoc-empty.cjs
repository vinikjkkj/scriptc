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
/** @param {{}} x */
function g(x) { console.log(x.a, x.b, Object.keys(x).join()) }
/** @param {object} x */
function h(x) { console.log(x.a, x.b) }
g(box.o); h(box.o)
