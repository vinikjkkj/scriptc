function make(n) { return { add: () => { n = n + 1; return n } } }
function still(n) { return { add: () => n + 1 } }
function conv(k) { return make(k) }
function calm(k) { return still(k) }
function run(keys) {
  const a = []
  for (let i = 0; i < 60; i++) a[i] = conv(keys[i % 2])
  const b = []
  for (let i = 0; i < 60; i++) b[i] = calm(keys[i % 2])
  let t = ''
  for (let i = 0; i < 60; i++) t += String(a[i].add.call(null)) + ',' + String(a[i].add.call(null)) + ',' + String(b[i].add.call(null)) + ';'
  return t
}
console.log(run([10, 20]))
