let n = 0
const bag = {}
Object.defineProperty(bag, 'x', { get() { n = n + 1; return n }, enumerable: true })
const defined = {}
Object.defineProperty(defined, 'y', { get() { n = n + 1; return n }, enumerable: true })
const proxied = new Proxy({ z: 0 }, { get(t, p) { n = n + 1; return n }, has(t, p) { n = n + 1; return true } })
const spreadable = {}
Object.defineProperty(spreadable, 's', { get() { n = n + 1; return n }, enumerable: true })
const tagged = {}
Object.defineProperty(tagged, Symbol.toStringTag, { get() { n = n + 1; return 'T' + n } })
function one(v) { return { a: v.a, x: bag.x } }
function two(v) { return { a: v.a, y: defined.y } }
function three(v) { return { a: v.a, z: proxied.z } }
function four(v) { return { a: v.a, h: 'q' in proxied, n: n } }
function five(v) { const c = { ...spreadable }; return { a: v.a, s: c.s } }
function six(v) { return { a: v.a, t: Object.prototype.toString.call(tagged) } }
function run(items) {
  const o1 = [], o2 = [], o3 = [], o4 = [], o5 = [], o6 = []
  for (let i = 0; i < 40; i++) o1[i] = one(items[i % 3])
  for (let i = 0; i < 40; i++) o2[i] = two(items[i % 3])
  for (let i = 0; i < 40; i++) o3[i] = three(items[i % 3])
  for (let i = 0; i < 40; i++) o4[i] = four(items[i % 3])
  for (let i = 0; i < 40; i++) o5[i] = five(items[i % 3])
  for (let i = 0; i < 40; i++) o6[i] = six(items[i % 3])
  let t = ''
  for (let i = 0; i < 40; i += 3) t += o1[i].x + ',' + o2[i].y + ',' + o3[i].z + ',' + o4[i].h + o4[i].n + ',' + o5[i].s + ',' + o6[i].t + ';'
  return t + n
}
console.log(run([{ a: 1 }, { a: 2 }, { a: 3 }]))
