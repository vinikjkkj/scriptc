let calls = 0
function older(x: unknown): string { calls = calls + 1; return "o" + String(x) + calls }
function other(x: unknown): string { return "p" + String(x) }
function conv(k: string): unknown {
  const f: (x: number) => string = k === "a" ? older : other
  return { f: f, k: k }
}
function run(keys: string[]): string {
  const out: any[] = []
  for (let i = 0; i < 60; i++) out[i] = conv(keys[i % 3]!)
  let t = ""
  for (let i = 0; i < 60; i++) t += out[i].f.call(null, i % 5) + out[i].k + ";"
  return t + calls
}
console.log(run(["a", "b", "a"]))
