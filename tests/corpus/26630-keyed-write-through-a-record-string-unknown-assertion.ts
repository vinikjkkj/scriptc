// A keyed write through a `Record<string, unknown>` assertion over a record with fields of several types: the assertion changes
// no representation, so the write lands in the record's own fields (zapo message/context-info.ts `mergeContextInfo`).
interface M {
  a?: { x?: number | null } | null;
  b?: { x?: number | null; t?: string | null } | null;
  c?: string | null;
}
function f(m: M, key: string): M {
  const next: M = { ...m };
  (next as Record<string, unknown>)[key] = { x: 7 };
  return next;
}
const r = f({ c: "q" }, "a");
console.log(r.a?.x, r.c, Object.keys(r).join());
const s: M = f({ c: "q" }, "c".length > 0 ? "b" : "a");
console.log(s.b?.x, s.b?.t, Object.keys(s).join(), s.a?.x);
function g(m: M, v: unknown, key: string): string {
  try {
    (m as Record<string, unknown>)[key] = v;
  } catch (e) {
    return (e as Error).name + " " + String(m.c);
  }
  return String(m.c);
}
console.log(g({ c: "z" }, "w", "c"), g({ c: "z" }, null, "c"), g({}, undefined, "c"));
function h(m: M): void {
  (m as Record<string, unknown>)["a"] = { x: 9 };
  console.log(m.a?.x, Object.keys(m).join());
}
h({ c: "lit" });
// The same writes on a view of a parsed object, which keeps the object behind the record.
const parsed = JSON.parse('{"c":"parsed","b":{"x":1}}') as M;
h(parsed);
console.log(g(parsed, "v", "c"), parsed.c, parsed.b?.x, JSON.stringify(f(parsed, "b").b ?? null));
