function box(k) { const o = { c: k }; return { next: () => { o.c = o.c + 1; return o.c }, z: k } }
function list(k) { const a = [k]; return { next: () => { a.push(a.length); return a.join("-") }, z: k } }
function run(keys) {
  let t = ''
  const a = []
  for (let i = 0; i < 40; i++) a[i] = box(keys[i % 2])
  for (let i = 0; i < 40; i++) t += String(a[i].next.call(null)) + ',' + String(a[i].next.call(null)) + ';'
  const b = []
  for (let i = 0; i < 40; i++) b[i] = list(keys[i % 2])
  for (let i = 0; i < 40; i++) t += String(b[i].next.call(null)) + ',' + String(b[i].next.call(null)) + ';'
  return t
}
console.log(run([10, 20]))
