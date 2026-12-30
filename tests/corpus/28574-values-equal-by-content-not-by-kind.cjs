function conv(v, w) { return { s: String(v) + typeof v, inv: String(1 / v), w: String(w.k) + typeof w.k, z: w.k } }
function run(vals, ws) {
  const out = []
  for (let i = 0; i < 180; i++) out[i] = conv(vals[i % vals.length], ws[(i >> 1) % ws.length])
  let t = ''
  for (let i = 0; i < 180; i++) t += out[i].s + '|' + out[i].inv + '|' + out[i].w + ';'
  return t
}
console.log(run([0, -0, '0', 1, '1', true, null, undefined, NaN, '', false], [{ k: 0 }, { k: -0 }, { k: null }, { k: undefined }, { k: NaN }, { k: '0' }, { k: 0n }, { k: false }]))
