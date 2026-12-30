function conv(k: string): unknown {
  let n = 0
  function g(x: unknown): string { n = n + 1; return k + String(x) + n }
  const f: (x: number) => string = g
  return { f: f, k: k }
}
function run(keys: string[]): string {
  const out: any[] = []
  for (let i = 0; i < 60; i++) out[i] = conv(keys[i % 2]!)
  let t = ""
  for (let i = 0; i < 60; i++) t += out[i].f.call(null, 1) + out[i].f.call(null, 2) + ";"
  return t
}
console.log(run(["a", "b"]))
