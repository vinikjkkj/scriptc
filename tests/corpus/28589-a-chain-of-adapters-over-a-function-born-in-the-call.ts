function wrap1(g: (x: number) => string): any { return g }
function wrap2(g: any): (x: number) => any { return g }
function wrap3(g: (x: number) => any): (x: number) => number { return g }
function wrap4(g: (x: number) => number): any { return g }
function conv(v: any): any {
  let n = 0
  const base = (x: any): any => { n = n + 1; return x + n }
  const f: any = wrap4(wrap3(wrap2(wrap1(wrap2(wrap1(base))))))
  return { f: f, k: v.k }
}
function run(objs: any): string {
  const out: any[] = []
  for (let i = 0; i < 60; i++) out[i] = conv(objs[i % 2])
  let t = ""
  for (let i = 0; i < 60; i++) t += out[i].f.call(null, 1) + "," + out[i].f.call(null, 1) + out[i].k + ";"
  return t
}
console.log(run([{ k: "a" }, { k: "b" }]))
