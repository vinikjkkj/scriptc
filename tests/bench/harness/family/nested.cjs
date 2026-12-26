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
function f() { const { o: { n } } = box; console.log(n.c)
  const { n: m } = box.o; console.log(m.c); const { o: { a, b } } = box; console.log(a, b) }
f()
