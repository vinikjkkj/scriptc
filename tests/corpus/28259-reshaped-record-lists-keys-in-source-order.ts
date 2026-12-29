// Corpus 28259: a record a reshape built (`x as unknown as T` over a wider object) lists its keys as its source did.
interface Session { regId: number; prev: number[] }
function show(tag: string, s: Session): void {
  console.log(tag, Object.keys(s).join(","));
  console.log(tag, JSON.stringify(Object.values(s)));
  console.log(tag, JSON.stringify(Object.entries(s)));
  console.log(tag, JSON.stringify(s));
  console.log(tag, JSON.stringify([s, { in: s }]));
  console.log(tag, JSON.stringify(s, null, 2));
  for (const k in s) console.log(tag, "in", k);
}
const around = { savedAt: "a", regId: 1, mid: true, prev: [1], tail: undefined, last: 2 };
show("around", around as unknown as Session);
const after = { regId: 2, prev: [2], note: "n" };
show("after", after as unknown as Session);
const numbered = { z: 1, regId: 3, "7": "seven", prev: [3], "2": "two" };
show("numbered", numbered as unknown as Session);
const marker = { "_@ord@regId": "a user key", regId: 4, prev: [4], "__ord@": 1, "@ord@prev": 2 };
show("marker", marker as unknown as Session);
const exact = { regId: 5, prev: [5] };
show("exact", exact);
const open: Record<string, unknown> = { a: 1, regId: 6, prev: [6], b: 2 };
delete open["a"];
open["a"] = 3;
show("reopened", open as unknown as Session);
