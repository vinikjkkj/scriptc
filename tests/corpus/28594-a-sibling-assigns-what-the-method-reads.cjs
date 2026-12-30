function make(n) { return { read: () => n, bump: () => { n = n + 1; return n } } }
function conv(k) { return make(k) }
function run(keys) {
  const out = []
  for (let i = 0; i < 60; i++) out[i] = conv(keys[i % 2])
  for (let i = 0; i < 60; i += 7) out[i].bump.call(null)
  let t = ''
  for (let i = 0; i < 60; i++) t += String(out[i].read.call(null)) + ';'
  return t
}
console.log(run([10, 20]))
