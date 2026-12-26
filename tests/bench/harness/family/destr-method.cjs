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
  run() { const { o } = this; console.log(o.a, o.b); this.o.a = 5; console.log('alias', o.a) } }
new K().run()
