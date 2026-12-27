// Tuples and arrays of tuples.
type Full = { id: string; n: number };
function build(): [Full, Full] {
  return [{ id: "a", n: 1 }, { id: "b", n: 2 }];
}
function many(): [string, Full][] {
  return [["k", { id: "c", n: 3 }]];
}
const src = build();
const dst: [{ id: string }, { id: string }] = src;
dst[0].id = "z";
console.log(src[0].id, dst[0].id, dst[1].id, JSON.stringify(dst));
const m = many();
const md: [string, { id: string }][] = m;
for (const [k, v] of md) {
  v.id = "y";
  console.log(k, v.id);
}
console.log(m[0]![1].id, JSON.stringify(md));
