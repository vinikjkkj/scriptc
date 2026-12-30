const log = []
function make(v) {
  let n = 0
  const inc = () => { n = n + 1; return v.k + n }
  const read = () => v.k
  return { inc: inc, read: read, k: v.k }
}
function run(objs) {
  const out = []
  for (let i = 0; i < 60; i++) out[i] = make(objs[i % objs.length])
  let t = ''
  for (let i = 0; i < 60; i++) t += out[i].inc.call(null) + out[i].inc.call(null) + out[i].read.call(null) + ';'
  return t
}
console.log(run([{ k: 'a' }, { k: 'b' }]))
