function conv(v: any): any {
  let n = 0
  const g = (x: any): any => { n = n + 1; return v.k + x + n }
  const f: (x: number) => string = g
  return { f: f, k: v.k }
}
function run(objs: any): string {
  const out: any[] = []
  for (let i = 0; i < 60; i++) out[i] = conv(objs[i % 2])
  let t = ""
  for (let i = 0; i < 60; i++) t += out[i].f.call(null, 1) + out[i].f.call(null, 2) + ";"
  return t
}
console.log(run([{ k: "a" }, { k: "b" }]))
