// Members of different types over a union whose record arm is a view.
type FullA = { kind: "a"; v: string; extra: number };
type B = { kind: "b"; v: number };
function make(which: boolean): FullA | B {
  return which ? { kind: "a", v: "x", extra: 1 } : { kind: "b", v: 7 };
}
for (const which of [true, false]) {
  const src = make(which);
  const u: { kind: "a"; v: string } | B = src;
  console.log(u.v, u["v"], u.kind);
  switch (u.kind) {
    case "a":
      u.v = "w";
      console.log(u.v, src.v);
      break;
    case "b":
      console.log(u.v + 1);
      break;
  }
  console.log(u.v);
}
