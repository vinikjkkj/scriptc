// Lifted elements collected into a union array and read back through both names.
type Full = { kind: "a"; a: string; extra: number };
type A = { kind: "a"; a: string };
type B = { kind: "b"; b: number };
function build(): Full[] {
  return [{ kind: "a", a: "x", extra: 1 }];
}
const src = build();
const dst: A[] = src;
const all: (A | B)[] = [];
for (const d of dst) all.push(d);
const one: A | B = dst[0]!;
console.log(one.kind, all[0]!.kind);
if (one.kind === "a") {
  one.a = "w";
  console.log(one.a, src[0]!.a, dst[0]!.a);
}
console.log(JSON.stringify(all), JSON.stringify(one));
