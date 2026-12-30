function conv(v) { return { s: String(v) + typeof v, inv: String(1 / v), z: v } }
function part(w) { return { w: String(w.k) + typeof w.k, z: w.k } }
function run(vals, ws) {
  let t = ''
  for (let round = 0; round < vals.length; round++) {
    const out = []
    for (let i = 0; i < 40; i++) out[i] = conv(vals[round][i % vals[round].length])
    for (let i = 0; i < 40; i++) t += out[i].s + '|' + out[i].inv + ';'
  }
  for (let round = 0; round < ws.length; round++) {
    const out = []
    for (let i = 0; i < 40; i++) out[i] = part(ws[round][i % ws[round].length])
    for (let i = 0; i < 40; i++) t += out[i].w + ';'
  }
  return t
}
console.log(run([[0, -0], [1, '1', true], ['', false, 0, '0'], [null, undefined], [NaN, 'NaN']], [[{ k: 0 }, { k: -0 }], [{ k: null }, { k: undefined }], [{ k: NaN }, { k: 'NaN' }], [{ k: 0n }, { k: 0 }, { k: '0' }, { k: false }]]))
