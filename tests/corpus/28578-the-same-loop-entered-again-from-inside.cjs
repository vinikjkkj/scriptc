let depth = 0
let hook = function () { return '' }
function conv(v) {
  if (v.k === 'r' && depth < 2) { depth = depth + 1; const inner = hook(); depth = depth - 1; return { k: v.k, n: inner.length } }
  return { k: v.k, n: depth }
}
function run(objs) {
  const out = []
  for (let i = 0; i < 40; i++) out[i] = conv(objs[i % objs.length])
  let t = ''
  for (let i = 0; i < 40; i++) t += out[i].k + out[i].n
  return t
}
hook = () => run([{ k: 'a' }, { k: 'r' }, { k: 'a' }])
console.log(run([{ k: 'a' }, { k: 'r' }, { k: 'a' }]))
