// The union re-tag composed with per-arm width lifts: a whole union flows
// into a wider union where a RECORD or ARRAY arm has no identical
// destination arm but width-lifts into exactly one (SEMANTICS.md 36's
// findRoute rule, extended past single records).
type Full = { id: string; n: number };

// The shipped single-record-arm direction still composes (regression pin).
function findRoute(flag: boolean): { hostname: string; port: number; extra?: string } | undefined {
  return flag ? { hostname: "h", port: 80, extra: "e" } : undefined;
}
const route: { hostname: string; port: number } | undefined = findRoute(true);
console.log(route === undefined ? "none" : `${route.hostname}:${route.port}`);

