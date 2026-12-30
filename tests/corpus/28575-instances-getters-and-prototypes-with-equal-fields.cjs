let reads = 0
class P { constructor(k) { this.k = k } }
function conv(o) { return { k: String(o.k), t: typeof o.k } }
function run(objs) {
  const out = []
  for (let i = 0; i < 160; i++) out[i] = conv(objs[i % objs.length])
  let t = ''
  for (let i = 0; i < 160; i++) t += out[i].k + out[i].t + ';'
  return t + reads
}
const viaProto = Object.create({ k: 'proto' })
const own = Object.create({ k: 'hidden' }); own.k = 'a'
const got = { get k() { reads = reads + 1; return 'g' + reads } }
const defined = {}; Object.defineProperty(defined, 'k', { get() { reads = reads + 1; return 'd' }, enumerable: true })
const gone = { k: 'a' }; delete gone.k
console.log(run([{ k: 'a' }, new P('a'), { k: undefined }, got, defined, viaProto, own, gone, new P(undefined), {}]))
