let thrown = 0
function conv(v) {
  if (v.k === 'bad') { thrown = thrown + 1; throw new Error('bad ' + thrown) }
  return { k: v.k, n: thrown }
}
function run(objs) {
  const out = []
  let errs = ''
  for (let i = 0; i < 90; i++) {
    try { out[i] = conv(objs[i % objs.length]) } catch (e) { errs += e.message + ';' }
  }
  let t = ''
  for (let i = 0; i < 90; i++) t += out[i] === undefined ? 'x' : out[i].k + out[i].n
  return t + errs + thrown
}
console.log(run([{ k: 'a' }, { k: 'b' }, { k: 'a' }, { k: 'bad' }, { k: 'a' }]))
