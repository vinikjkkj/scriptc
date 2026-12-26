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
try { throw box } catch ({ o }) { console.log(o.a, o.b) }
try { throw box.o } catch (e) { console.log(e.a, e.b) }
