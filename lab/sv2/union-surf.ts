type Full = { kind: "a"; a: string; extra: number };
type B = { kind: "b"; b: number };
function make(which: boolean): Full | B {
  return which ? { kind: "a", a: "x", extra: 1 } : { kind: "b", b: 7 };
}
const u: { kind: "a"; a: string } | B = make(true);
console.log(u);
console.log("a" in u, "b" in u, "extra" in u);
const c = { ...u };
console.log(c.kind, JSON.stringify(c));
console.log(u.kind === "a" ? u.a : u.b);
