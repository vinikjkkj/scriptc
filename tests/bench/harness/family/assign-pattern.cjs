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
function f() { let o = {}; ({ o } = box); console.log(o.a, o.b)
  let p = {}; [p] = [box.o]; console.log(p.a, p.b) }
f()
