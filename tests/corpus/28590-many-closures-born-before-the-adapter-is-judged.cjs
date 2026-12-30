function conv(v) {
  let n = 0
  const f = () => { n = n + 1; return v.k + n }
  const fs = []
  for (let j = 0; j < 40; j++) fs[j] = () => j
  for (let j = 0; j < 40; j++) fs[j] = () => j + 1
  return { f: f, k: v.k }
}
function run(objs) {
  const out = []
  for (let i = 0; i < 60; i++) out[i] = conv(objs[i % 2])
  let t = ''
  for (let i = 0; i < 60; i++) t += out[i].f.call(null) + out[i].f.call(null) + ';'
  return t
}
console.log(run([{ k: 'a' }, { k: 'b' }]))
