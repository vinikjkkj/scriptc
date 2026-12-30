function forOf(n) { return { f: () => { for (n of [n + 1]) {} return n }, z: n } }
function forIn(n) { return { f: () => { const was = n; for (n in { a: 1 }) {} return String(was) + n }, z: n } }
function destructured(n) { return { f: () => { [n] = [n + 1]; return n }, z: n } }
function shorthand(n) { return { f: () => { ({ n } = { n: n + 1 }); return n }, z: n } }
function compound(n) { return { f: () => { n += 1; return n }, z: n } }
function logical(n) { return { f: () => { n ||= 1; n &&= n + 1; return n }, z: n } }
function nested(n) { return { f: () => { const g = () => { n = n + 1 }; g(); return n }, z: n } }
function run(keys) {
  let t = ''
  const a0 = []
  for (let i = 0; i < 40; i++) a0[i] = forOf(keys[i % 2])
  for (let i = 0; i < 40; i++) t += String(a0[i].f.call(null)) + ',' + String(a0[i].f.call(null)) + ';'
  t += '\n'
  const a1 = []
  for (let i = 0; i < 40; i++) a1[i] = forIn(keys[i % 2])
  for (let i = 0; i < 40; i++) t += String(a1[i].f.call(null)) + ',' + String(a1[i].f.call(null)) + ';'
  t += '\n'
  const a2 = []
  for (let i = 0; i < 40; i++) a2[i] = destructured(keys[i % 2])
  for (let i = 0; i < 40; i++) t += String(a2[i].f.call(null)) + ',' + String(a2[i].f.call(null)) + ';'
  t += '\n'
  const a3 = []
  for (let i = 0; i < 40; i++) a3[i] = shorthand(keys[i % 2])
  for (let i = 0; i < 40; i++) t += String(a3[i].f.call(null)) + ',' + String(a3[i].f.call(null)) + ';'
  t += '\n'
  const a4 = []
  for (let i = 0; i < 40; i++) a4[i] = compound(keys[i % 2])
  for (let i = 0; i < 40; i++) t += String(a4[i].f.call(null)) + ',' + String(a4[i].f.call(null)) + ';'
  t += '\n'
  const a5 = []
  for (let i = 0; i < 40; i++) a5[i] = logical(keys[i % 2])
  for (let i = 0; i < 40; i++) t += String(a5[i].f.call(null)) + ',' + String(a5[i].f.call(null)) + ';'
  t += '\n'
  const a6 = []
  for (let i = 0; i < 40; i++) a6[i] = nested(keys[i % 2])
  for (let i = 0; i < 40; i++) t += String(a6[i].f.call(null)) + ',' + String(a6[i].f.call(null)) + ';'
  t += '\n'
  return t
}
console.log(run([10, 20]))
