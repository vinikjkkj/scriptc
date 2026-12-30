function box(k) { const o = { c: k }; return { next: () => { o.c = o.c + 1; return o.c } } }
function list(k) { const a = [k]; return { next: () => { a.push(a.length); return a.join('-') } } }
function held(k) { const m = new Map([['c', k]]); return { next: () => { m.set('c', m.get('c') + 1); return m.get('c') } } }
function twice(out) {
  let t = ''
  for (let i = 0; i < 40; i++) t += out[i].next.call(null) + ',' + out[i].next.call(null) + ';'
  return t + '\n'
}
function run(keys) {
  let t = ''
  const a = []
  for (let i = 0; i < 40; i++) a[i] = box(keys[i % 2])
  t += twice(a)
  const b = []
  for (let i = 0; i < 40; i++) b[i] = list(keys[i % 2])
  t += twice(b)
  const c = []
  for (let i = 0; i < 40; i++) c[i] = held(keys[i % 2])
  t += twice(c)
  return t
}
console.log(run([10, 20]))
