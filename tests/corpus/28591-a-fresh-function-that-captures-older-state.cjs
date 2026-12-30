let gen = 0
const older = { n: 0 }
function conv(v) {
  const seen = gen
  const k = v.k + seen + older.n
  return { f: () => k, k: v.k }
}
function run(items) {
  const out = []
  for (let i = 0; i < 90; i++) out[i] = conv(items[i])
  let t = ''
  for (let i = 0; i < 90; i++) t += out[i].f.call(null) + ';'
  return t
}
const items = []
for (let i = 0; i < 90; i++) {
  if (i === 30) items.push({ get k() { gen = 5; return 'a' } })
  else if (i === 60) items.push({ get k() { older.n = older.n + 7; return 'a' } })
  else items.push({ k: i % 2 ? 'a' : 'b' })
}
console.log(run(items))
