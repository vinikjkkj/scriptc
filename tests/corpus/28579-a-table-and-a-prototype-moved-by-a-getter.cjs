const table = ['t0', 't1']
function conv(i, s) { return { a: table[i], b: String(s.extra), c: String(table.length) } }
function run(items) {
  const out = []
  for (let n = 0; n < 90; n++) out[n] = conv(items[n].i, items[n].s)
  let t = ''
  for (let n = 0; n < 90; n++) t += out[n].a + out[n].b + out[n].c + ';'
  return t
}
const items = []
const s = 'str'
for (let n = 0; n < 90; n++) {
  if (n === 30) items.push({ get i() { table[0] = 'moved'; table.push('x'); return 0 }, s: s })
  else if (n === 60) items.push({ get i() { String.prototype.extra = 'E'; return 1 }, s: s })
  else items.push({ i: n % 2, s: s })
}
console.log(run(items))
