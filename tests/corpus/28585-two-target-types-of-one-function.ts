function base(x: unknown): string { return typeof x + String(x) }
function conv(k: string): unknown {
  if (k === "n") {
    const f: (x: number) => string = base
    return { f: f, k: k }
  }
  const g: (x: string) => string = base
  return { f: g, k: k }
}
function run(keys: string[]): string {
  const out: any[] = []
  for (let i = 0; i < 60; i++) out[i] = conv(keys[i % 3]!)
  let t = ""
  for (let i = 0; i < 60; i++) t += out[i].k === "n" ? out[i].f.call(null, i % 4) + ";" : out[i].f.call(null, "s" + (i % 4)) + ";"
  return t
}
console.log(run(["n", "s", "n"]))
