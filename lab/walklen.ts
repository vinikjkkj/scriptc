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
for (const mode of ["append", "shorten"]) {
  for (const m of ms) {
    const a: number[] = [1, 2, 3, 4];
    let n = 0;
    const seen: string[] = [];
    const step = (x: number, i: number): boolean => {
      seen.push(`${i}:${x}`);
      if (n++ === 0) {
        if (mode === "append") { a.push(100); a.push(101); }
        if (mode === "shorten") a.length = 2;
      }
      return m === "every";
    };
    let r = "";
    if (m === "forEach") a.forEach((x, i) => { step(x, i); });
    else if (m === "map") r = JSON.stringify(a.map((x, i) => step(x, i)));
    else if (m === "filter") r = JSON.stringify(a.filter((x, i) => step(x, i)));
    else if (m === "some") r = String(a.some((x, i) => step(x, i)));
    else if (m === "every") r = String(a.every((x, i) => step(x, i)));
    else if (m === "find") r = String(a.find((x, i) => step(x, i)));
    else if (m === "findIndex") r = String(a.findIndex((x, i) => step(x, i)));
    else if (m === "reduce") r = String(a.reduce((acc, x, i) => { step(x, i); return acc; }, 0));
    else if (m === "reduceRight") r = String(a.reduceRight((acc, x, i) => { step(x, i); return acc; }, 0));
    else if (m === "findLast") r = String(a.findLast((x, i) => step(x, i)));
    else if (m === "findLastIndex") r = String(a.findLastIndex((x, i) => step(x, i)));
    else r = JSON.stringify(a.flatMap((x, i) => [step(x, i)]));
    out.push(`typed ${mode} ${m} ${seen.join(",")} => ${r} len ${a.length}`);
  }
}
for (const m of ["forEach", "map", "filter", "some", "every", "find", "findIndex", "reduce"]) {
  const u: any = mk();
  const seen: string[] = [];
  let n = 0;
  const cb = (p: any, q: any, r: any): boolean => {
    seen.push(m === "reduce" ? `${r}:${q}` : `${q}:${p}`);
    if (n++ === 0) u.push(100);
    return m === "every";
  };
  (Array.prototype as any)[m].call(u, cb, 0);
  out.push(`viacall ${m} ${seen.join(",")}`);
}
console.log(out.join("\n"));
