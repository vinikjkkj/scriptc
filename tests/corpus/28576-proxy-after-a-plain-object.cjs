let trapped = 0
function conv(o) { return { k: o.k, j: o.j } }
function run(objs) {
  const out = []
  for (let i = 0; i < 60; i++) out[i] = conv(objs[i % objs.length])
  let t = ''
  for (let i = 0; i < 60; i++) t += out[i].k + out[i].j + ';'
  return t + trapped
}
const target = JSON.parse('{"k":"a","j":"b"}')
const proxy = new Proxy(target, { get(t, p) { trapped = trapped + 1; return t[p] + trapped } })
console.log(run([target, target, proxy, target]))
