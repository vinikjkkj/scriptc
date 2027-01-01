const out: string[] = [];
const ms = ["forEach", "map", "filter", "some", "every", "find", "findIndex", "reduce", "reduceRight", "findLast", "findLastIndex", "flatMap"];
function mk(): any { return JSON.parse("[1,2,3,4]"); }
for (const mode of ["append", "shorten", "holes"]) {
  for (const m of ms) {
    const u: any = mk();
    if (mode === "holes") { u.length = 2; u[3] = 9; }
    let n = 0;
    const seen: string[] = [];
    const step = (x: any, i: any): boolean => {
      seen.push(`${i}:${x}`);
      if (n++ === 0) {
        if (mode === "append") { u.push(100); u.push(101); }
        if (mode === "shorten") u.length = 2;
      }
      return m === "every";
    };
    const cb: any = m.startsWith("reduce") ? (acc: any, x: any, i: any) => { step(x, i); return acc; } : step;
    const r: any = m.startsWith("reduce") ? u[m](cb, 0) : u[m](cb);
    out.push(`untyped ${mode} ${m} ${seen.join(",")} => ${JSON.stringify(r)} len ${u.length}`);
  }
}
console.log(out.join("\n"));
