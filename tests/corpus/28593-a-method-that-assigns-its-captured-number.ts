function make(n: number): unknown {
  function add(): number { n = n + 1; return n }
  return { add: add }
}
function still(n: number): unknown {
  function add(): number { return n + 1 }
  return { add: add }
}
function conv(k: number): unknown { return make(k) }
function calm(k: number): unknown { return still(k) }
function run(keys: number[]): string {
  const a: any[] = []
  for (let i = 0; i < 60; i++) a[i] = conv(keys[i % 2]!)
  const b: any[] = []
  for (let i = 0; i < 60; i++) b[i] = calm(keys[i % 2]!)
  let t = ""
  for (let i = 0; i < 60; i++) t += a[i].add.call(null) + "," + a[i].add.call(null) + "," + b[i].add.call(null) + ";"
  return t
}
console.log(run([10, 20]))
