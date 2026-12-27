// The union re-tag composed with per-arm width lifts: a whole union flows
// into a wider union where a RECORD or ARRAY arm has no identical
// destination arm but width-lifts into exactly one (SEMANTICS.md 36's
// findRoute rule, extended past single records).
type Full = { id: string; n: number };

// A NESTED-width arm: the record arm's own field narrows inside the lift.
type Node2 = { label: string; inner: { keep: string; drop: number } };
function nested(flag: boolean): Node2 | undefined {
  return flag ? { label: "L", inner: { keep: "k", drop: 3 } } : undefined;
}
const nv: { label: string; inner: { keep: string } } | undefined = nested(true);
console.log(nv === undefined ? "none" : `${nv.label}/${nv.inner.keep}`);
