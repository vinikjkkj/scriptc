class Box {
  constructor() { this.n = 1; this.s = 'a'; this.b = true }
  bump() { this.n += 1; return this.n }
}
function show(x) { console.log(x.n, x.s, x.b) }
const b = new Box()
show(b)
console.log(b.bump())
function put(o, k, v) { o[k] = v }
const other = {}
put(other, process.argv[2] || 'z', process.argv[3])
console.log(Object.keys(other).length)
