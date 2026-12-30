const keep = []
function make(k) {
  let n = k
  keep.push(() => { n = n + '!' })
  return { read: () => n }
}
function run(keys) {
  const out = []
  for (let i = 0; i < 60; i++) out[i] = make(keys[i % keys.length])
  keep[0]()
  keep[2]()
  let t = ''
  for (let i = 0; i < 60; i++) t += out[i].read.call(null) + ';'
  return t
}
console.log(run(['a', 'b']))
