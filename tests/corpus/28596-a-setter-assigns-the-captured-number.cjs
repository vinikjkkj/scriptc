function make(n) {
  const read = () => n
  return { read: read, z: n, /** @param {any} x */ set v(x) { n = x } }
}
function conv(k) { return make(k) }
function run(keys) {
  const out = []
  for (let i = 0; i < 60; i++) out[i] = conv(keys[i % 2])
  let t = ''
  for (let i = 0; i < 60; i++) t += out[i].read.call(null) + ';'
  return t
}
console.log(run([10, 20]))
