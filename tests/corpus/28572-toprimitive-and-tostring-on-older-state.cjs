let n = 0
const tag = { [Symbol.toPrimitive]() { n = n + 1; return 't' + n } }
const word = { toString() { n = n + 1; return 'w' + n } }
const list = [word]
function conv(v) { return { a: v.a, p: `${tag}`, q: String(word), r: '' + list } }
function run(items) {
  const out = []
  for (let i = 0; i < 60; i++) out[i] = conv(items[i % 3])
  let t = ''
  for (let i = 0; i < 60; i += 7) t += out[i].p + out[i].q + out[i].r + ';'
  return t + n
}
console.log(run([{ a: 1 }, { a: 2 }, { a: 3 }]))
