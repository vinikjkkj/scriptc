function conv(o) { if (o.tag) return { r: o.tag + o.v }; return { r: 'none' + o.v } }
function run(items) {
  const out = []
  for (let i = 0; i < 80; i++) out[i] = conv(items[i])
  let t = ''
  for (let i = 0; i < 80; i++) t += out[i].r + ';'
  return t
}
const items = []
const shared = { tag: 'T', v: 1 }
for (let i = 0; i < 80; i++) {
  if (i < 40) items.push(shared)
  else if (i === 40) items.push({ get v() { shared.tag = 'U'; return 2 }, tag: 'z' })
  else items.push(shared)
}
console.log(run(items))
