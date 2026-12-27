// The union re-tag composed with per-arm width lifts: a whole union flows
// into a wider union where a RECORD or ARRAY arm has no identical
// destination arm but width-lifts into exactly one (SEMANTICS.md 36's
// findRoute rule, extended past single records).
type Full = { id: string; n: number };

// Discriminated arms each width-lift into their one matching destination.
type A = { kind: "a"; a: string; extra: number };
type B = { kind: "b"; b: number };
function make(which: boolean): A | B {
  return which ? { kind: "a", a: "x", extra: 1 } : { kind: "b", b: 7 };
}
for (const which of [true, false]) {
  const v: { kind: "a"; a: string } | { kind: "b"; b: number } = make(which);
  if (v.kind === "a") console.log("a", v.a);
  else console.log("b", v.b);
}

