// A view record wrapped into a union: the shared member read reaches the source (main: segfault).
type Full = { kind: "a"; a: string; extra: number };
type A = { kind: "a"; a: string };
type B = { kind: "b"; b: number };
const full: Full = { kind: "a", a: "x", extra: 1 };
const a: A = full;
const v: A | B = Math.random() < 2 ? a : { kind: "b", b: 1 };
console.log(v.kind);
if (v.kind === "a") {
  console.log(v.a);
  v.a = "w";
}
console.log(full.a, a.a);
full.a = "q";
if (v.kind === "a") console.log(v.a);
console.log(JSON.stringify(v));
