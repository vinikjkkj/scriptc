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
function f() { const s = { ...box.o }; console.log(s.a, s.b, Object.keys(s).join())
  const t = { ...box.o, z: 1 }; console.log(t.a, t.z, Object.keys(t).join()) }
f()
