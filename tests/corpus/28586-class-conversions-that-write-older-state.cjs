let n = 0
class Count { valueOf() { n = n + 1; return n } }
class Word { toString() { n = n + 1; return 'w' + n } }
class Got { get x() { n = n + 1; return n } }
const c = new Count(), w = new Word(), g = new Got()
function conv(v) { return { a: v.a, b: c * 1, d: '' + w, e: `${w}`, f: String(w), h: g.x, i: c + 1, j: c > 0 } }
function run(items) {
  const out = []
  for (let i = 0; i < 60; i++) out[i] = conv(items[i % 3])
  let t = ''
  for (let i = 0; i < 60; i += 7) t += out[i].b + out[i].d + out[i].e + out[i].f + ',' + out[i].h + ',' + out[i].i + ';'
  return t + n
}
console.log(run([{ a: 1 }, { a: 2 }, { a: 3 }]))
