function wrap1(g: (x: number) => string): (x: number) => unknown { return g }
function wrap2(g: (x: number) => unknown): (x: number, y: number) => unknown { return g }
function wrap3(g: (x: number, y: number) => unknown): (x: number, y: number, z: number) => unknown { return g }
function conv(k: string): unknown {
  let n = 0
  function base(x: unknown): string { n = n + 1; return String(x) + n }
  const f = wrap3(wrap2(wrap1(base)))
  return { f: f, k: k }
}
function run(keys: string[]): string {
  const out: any[] = []
  for (let i = 0; i < 60; i++) out[i] = conv(keys[i % 2]!)
  let t = ""
  for (let i = 0; i < 60; i++) t += out[i].f.call(null, 1, 2, 3) + "," + out[i].f.call(null, 1, 2, 3) + out[i].k + ";"
  return t
}
console.log(run(["a", "b"]))
