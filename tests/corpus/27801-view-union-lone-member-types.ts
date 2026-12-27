// A view record in a union whose arms give one member different types: the keyed read reaches the source.
type Full = { kind: "a"; v: string; extra: number };
type A = { kind: "a"; v: string };
type B = { kind: "b"; v: number };
const full: Full = { kind: "a", v: "x", extra: 1 };
const a: A = full;
for (const pick of [true, false]) {
  const u: A | B = pick ? a : { kind: "b", v: 7 };
  console.log(u.v, u["v"], u.kind);
  if (u.kind === "a") {
    u.v = "w";
    console.log(u.v, full.v);
  } else console.log(u.v + 1);
  console.log(u.v);
}
