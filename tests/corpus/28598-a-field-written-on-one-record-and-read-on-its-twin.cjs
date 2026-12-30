function conv(k) { return { k: k, m: 'x' } }
function run(keys) {
  const out = []
  for (let i = 0; i < 60; i++) out[i] = conv(keys[i % 2])
  const first = out[0]
  first.m = 'written'
  out[1].k = 99
  let t = ''
  for (let i = 0; i < 8; i++) t += out[i].k + out[i].m + ';'
  return t
}
console.log(run([10, 20]))
