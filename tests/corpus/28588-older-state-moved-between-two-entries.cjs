let epoch = 'a'
const table = { k: 'x' }
function conv(v) { return { r: v.k + epoch + table.k, z: v.k } }
function run(items) {
  let t = ''
  for (let round = 0; round < 5; round++) {
    const out = []
    for (let i = 0; i < 30; i++) out[i] = conv(items[i % 3])
    for (let i = 0; i < 30; i += 4) t += out[i].r + ';'
    epoch = epoch + round
    table.k = table.k + round
  }
  return t
}
console.log(run([{ k: '1' }, { k: '2' }, { k: '3' }]))
