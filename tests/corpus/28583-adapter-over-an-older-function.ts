let calls = 0
const older = (x: any): any => { calls = calls + 1; return "o" + x + calls }
const other = (x: any): any => "p" + x
function conv(v: any): any {
  const f: (x: number) => string = v.k === "a" ? older : other
  return { f: f, k: v.k }
}
function run(objs: any): string {
  const out: any[] = []
  for (let i = 0; i < 60; i++) out[i] = conv(objs[i % 3])
  let t = ""
  for (let i = 0; i < 60; i++) t += out[i].f.call(null, i % 5) + out[i].k + ";"
  return t + calls
}
console.log(run([{ k: "a" }, { k: "b" }, { k: "a" }]))
