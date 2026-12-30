const counter = { n: 0, valueOf() { this.n = this.n + 1; return this.n } }
function conv(v) { return { a: v.a, c: counter * 1, d: counter - 0, e: +counter, f: Math.floor(counter), g: Math.max(counter, 0), h: counter + '', j: counter < 1000000 } }
function run(items) {
  const out = []
  for (let i = 0; i < 60; i++) out[i] = conv(items[i % 3])
  let t = ''
  for (let i = 0; i < 60; i += 7) t += out[i].c + ',' + out[i].d + ',' + out[i].e + ',' + out[i].f + ',' + out[i].g + ',' + out[i].h + ';'
  return t + counter.n
}
console.log(run([{ a: 1 }, { a: 2 }, { a: 3 }]))
