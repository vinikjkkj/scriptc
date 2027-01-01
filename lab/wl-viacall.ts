const out: string[] = [];
const ms = ["forEach", "map", "filter", "some", "every", "find", "findIndex", "reduce", "reduceRight", "findLast", "findLastIndex", "flatMap"];
function mk(): any { return JSON.parse("[1,2,3,4]"); }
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
