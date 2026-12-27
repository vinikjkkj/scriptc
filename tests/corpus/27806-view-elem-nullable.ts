// Elements that may be null or undefined.
type Full = { id: string; n: number };
function build(): (Full | null)[] {
  return [{ id: "a", n: 1 }, null];
}
function opt(): (Full | undefined)[] {
  return [undefined, { id: "b", n: 2 }];
}
const src = build();
const dst: ({ id: string } | null)[] = src;
for (const d of dst) {
  if (d !== null) d.id = d.id + "!";
  console.log(d === null ? "null" : d.id);
}
console.log(src[0]?.id, JSON.stringify(dst), JSON.stringify(src));
const o: ({ id: string } | undefined)[] = opt();
console.log(o[0]?.id ?? "u", o[1]?.id ?? "u");
