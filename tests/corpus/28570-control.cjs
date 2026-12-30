function conv(v) { return { a: v.a + 1, s: 'n' + v.a } }
function run(items) {
  const out = []
  for (let i = 0; i < 60; i++) out[i] = conv(items[i % 3])
  let t = ''
  for (let i = 0; i < 60; i += 7) t += out[i].a + out[i].s + ';'
  return t
}
console.log(run([{ a: 1 }, { a: 2 }, { a: 3 }]))
