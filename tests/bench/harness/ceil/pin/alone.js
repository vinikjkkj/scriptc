class Box {
  constructor() { this.n = 1; this.s = 'a'; this.b = true }
  bump() { this.n += 1; return this.n }
}
function show(x) { console.log(x.n, x.s, x.b) }
const b = new Box()
show(b)
console.log(b.bump())
