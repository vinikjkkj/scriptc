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
function f() { const { o } = box; new Promise((r) => r(box.o)).then(({ a, b }) => console.log(a, b, o.a))
  Promise.all([new Promise((r) => r(box))]).then(([{ o: p }]) => console.log(p.a, p.b)) }
f()
