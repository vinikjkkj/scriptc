function conv(k) { return { k: k } }
function func(k) { return { f: () => k } }
function run(keys) {
  const out = []
  for (let i = 0; i < 60; i++) out[i] = conv(keys[i % 2])
  const fs = []
  for (let i = 0; i < 60; i++) fs[i] = func(keys[i % 2])
  const seen = new Set()
  const methods = new Set()
  for (let i = 0; i < 60; i++) { seen.add(out[i]); methods.add(fs[i].f) }
  return String(seen.size) + ',' + methods.size + ',' + String(out[0] === out[2]) + ',' + String(fs[0].f === fs[2].f)
}
console.log(run([10, 20]))
