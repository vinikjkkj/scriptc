// Arrays of arrays: elements shared through both names, the result outliving its source.
type Full = { id: string; n: number };
function build(): Full[][] {
  return [[{ id: "a", n: 1 }], [{ id: "b", n: 2 }, { id: "c", n: 3 }]];
}
function outlive(): { id: string }[][] {
  const local = build();
  return local;
}
const src = build();
const dst: { id: string }[][] = src;
dst[0]![0]!.id = "z";
console.log(src[0]![0]!.id, dst[0]![0]!.id);
let keep: { id: string }[][] = [];
for (let i = 0; i < 200; i++) keep = outlive();
console.log(keep.map((r) => r.map((d) => d.id).join("+")).join(","), JSON.stringify(dst));
