function pick(x: string | string[] | undefined): string | string[] {
  return x || "d";
}
function num(x: number | string | null): number | string {
  return x || "d";
}
function both(x: string | string[] | undefined, y: string | string[]): string | string[] | undefined {
  return x && y;
}
for (const x of [undefined, "", "s", [] as string[], ["a", "b"]]) {
  const r = pick(x);
  console.log(Array.isArray(r) ? "list " + r.length : "str " + r);
  const w = both(x, "y");
  console.log(w === undefined ? "undef" : Array.isArray(w) ? "list " + w.length : "str " + w);
}
for (const x of [null, 0, 7, "", "s"]) console.log(num(x));
