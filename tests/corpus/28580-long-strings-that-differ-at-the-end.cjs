function conv(s) { return { tail: s === 'x'.concat(''), n: s.length, z: s } }
function run(list) {
  const out = []
  for (let i = 0; i < 90; i++) out[i] = conv(list[i % list.length])
  let t = ''
  for (let i = 0; i < 90; i++) t += String(out[i].tail) + out[i].n + out[i].z.slice(-3) + ';'
  return t
}
const base = 'x'.repeat(3000)
console.log(run([base + 'aaa', base + 'aab', 'x'.repeat(10) + 'aaa', base.slice(0) + 'aaa']))
