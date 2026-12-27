// Own-key surfaces and identity of lifted elements, and a lifted array outliving its source.
type Full = { id: string; n: number };
function build(): Full[] {
  return [{ id: "a", n: 1 }, { id: "b", n: 2 }];
}
function outlive(): { id: string }[] {
  const local = build();
  return local;
}
const src = build();
const dst: { id: string }[] = src;
for (const d of dst) {
  const c = { ...d };
  console.log(JSON.stringify(c), Object.keys(d).join(","), "n" in d);
  console.log(d);
}
console.log(dst[0] === dst[0], JSON.stringify(dst), dst.indexOf(dst[1]!), dst.includes(dst[0]!));
let keep: { id: string }[] = [];
for (let i = 0; i < 500; i++) keep = outlive();
console.log(keep.map((d) => d.id).join(","), JSON.stringify(keep));
