function conv(s) { return { tail: s.slice(-3), n: s.length } }
function run(list) {
  const out = []
  for (let i = 0; i < 90; i++) out[i] = conv(list[i % list.length])
  let t = ''
  for (let i = 0; i < 90; i++) t += out[i].tail + out[i].n + ';'
  return t
}
const base = 'x'.repeat(3000)
console.log(run([base + 'aaa', base + 'aab', 'x'.repeat(10) + 'aaa', base.slice(0) + 'aaa']))
