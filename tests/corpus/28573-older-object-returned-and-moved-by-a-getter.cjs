const shared = JSON.parse('{"x":0}')
const state = { x: 0 }
function conv(v) { return v === 'same' ? shared : { x: state.x, v: v, z: v } }
function run(items) {
  const out = []
  for (let i = 0; i < 80; i++) out[i] = conv(items[i].v)
  let t = ''
  for (let i = 0; i < 80; i++) t += out[i].x + '' + (out[i].v === undefined ? '-' : out[i].v) + ' '
  return t
}
const items = []
for (let i = 0; i < 80; i++) {
  const v = i % 2 ? 'same' : 'k'
  if (i === 40) items.push({ get v() { state.x = 7; shared.x = 9; return v } })
  else items.push({ v: v })
}
console.log(run(items))
