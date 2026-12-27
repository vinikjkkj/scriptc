// The union re-tag composed with per-arm width lifts: a whole union flows
// into a wider union where a RECORD or ARRAY arm has no identical
// destination arm but width-lifts into exactly one (SEMANTICS.md 36's
// findRoute rule, extended past single records).
type Full = { id: string; n: number };

// An ARRAY arm reshaping per element inside the re-tag.
function search(flag: boolean): Full[] | undefined {
  return flag ? [{ id: "a", n: 1 }, { id: "b", n: 2 }] : undefined;
}
const hitList: { id: string }[] | undefined = search(true);
const ids: string[] = [];
if (hitList !== undefined) for (const h of hitList) ids.push(h.id);
console.log(hitList === undefined ? "none" : ids.join(","));
const missList: { id: string }[] | undefined = search(false);
console.log(missList === undefined ? "none" : "some");

