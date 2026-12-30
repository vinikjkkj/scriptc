function make(n: number): unknown {
  function read(): number { return n }
  function bump(): number { n = n + 1; return n }
  return { read: read, bump: bump }
}
function conv(k: number): unknown { return make(k) }
function run(keys: number[]): string {
  const out: any[] = []
  for (let i = 0; i < 60; i++) out[i] = conv(keys[i % 2]!)
  for (let i = 0; i < 60; i += 7) out[i].bump.call(null)
  let t = ""
  for (let i = 0; i < 60; i++) t += out[i].read.call(null) + ";"
  return t
}
console.log(run([10, 20]))
