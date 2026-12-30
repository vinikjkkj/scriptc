const base = (x: any): any => typeof x + String(x)
function conv(v: any): any {
  if (v.k === "n") {
    const f: (x: number) => string = base
    return { f: f }
  }
  const g: (x: string) => string = base
  return { f: g }
}
function run(objs: any, args: any): string {
  const out: any[] = []
  for (let i = 0; i < 60; i++) out[i] = conv(objs[i % objs.length])
  let t = ""
  for (let i = 0; i < 60; i++) {
    try { t += out[i].f.call(null, args[i % args.length]) + ";" } catch (e) { t += "threw;" }
  }
  return t
}
console.log(run([{ k: "n" }, { k: "s" }, { k: "n" }], [1, "two", 3, "4", true]))
