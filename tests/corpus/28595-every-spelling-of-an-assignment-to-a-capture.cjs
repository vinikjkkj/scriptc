function forOf(n) { return { f: () => { for (n of [n + 1]) {} return n } } }
function forIn(n) { return { f: () => { const was = n; for (n in { a: 1 }) {} return String(was) + n } } }
function destructured(n) { return { f: () => { [n] = [n + 1]; return n } } }
function shorthand(n) { return { f: () => { ({ n } = { n: n + 1 }); return n } } }
function compound(n) { return { f: () => { n += 1; return n } } }
function logical(n) { let m = 0; return { f: () => { m ||= n; m &&= m + 1; return m } } }
function nested(n) { return { f: () => { const g = () => { n = n + 1 }; g(); return n } } }
function twice(out) {
  let t = ''
  for (let i = 0; i < 40; i++) t += String(out[i].f.call(null)) + ',' + String(out[i].f.call(null)) + ';'
  return t + '\n'
}
function run(keys) {
  let t = ''
  const a = []
  for (let i = 0; i < 40; i++) a[i] = forOf(keys[i % 2])
  t += twice(a)
  const b = []
  for (let i = 0; i < 40; i++) b[i] = forIn(keys[i % 2])
  t += twice(b)
  const c = []
  for (let i = 0; i < 40; i++) c[i] = destructured(keys[i % 2])
  t += twice(c)
  const d = []
  for (let i = 0; i < 40; i++) d[i] = shorthand(keys[i % 2])
  t += twice(d)
  const e = []
  for (let i = 0; i < 40; i++) e[i] = compound(keys[i % 2])
  t += twice(e)
  const f = []
  for (let i = 0; i < 40; i++) f[i] = logical(keys[i % 2])
  t += twice(f)
  const g = []
  for (let i = 0; i < 40; i++) g[i] = nested(keys[i % 2])
  t += twice(g)
  return t
}
console.log(run([10, 20]))
