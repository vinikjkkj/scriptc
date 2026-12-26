import out from './micro'
const N = 1000000
const names = ['opNew', 'msgNew', 'fieldWrite', 'oneof', 'hasOwn', 'method']
const fns = [out.opNew, out.msgNew, out.fieldWrite, out.oneof, out.hasOwn, out.method]
for (let i = 0; i < fns.length; i++) {
  const t0 = performance.now()
  const s = fns[i](N)
  console.log(names[i], 'ns/iter', (((performance.now() - t0) * 1e6) / N).toFixed(1), s)
}
