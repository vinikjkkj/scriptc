let n = 0
class Count { valueOf() { n = n + 1; return n } }
class Word { toString() { n = n + 1; return 'w' + n } }
class Got { get x() { n = n + 1; return n } }
const box = JSON.parse('{}')
box.c = new Count()
box.w = new Word()
box.g = new Got()
function conv(v) { return { a: v.a, b: box.c * 1, d: '' + box.w, e: `${box.w}`, f: String(box.w), h: box.g.x } }
function run(items) {
  const out = []
  for (let i = 0; i < 60; i++) out[i] = conv(items[i % 3])
  let t = ''
  for (let i = 0; i < 60; i += 7) t += out[i].b + out[i].d + out[i].e + out[i].f + ',' + out[i].h + ';'
  return t + n
}
console.log(run([{ a: 1 }, { a: 2 }, { a: 3 }]))
