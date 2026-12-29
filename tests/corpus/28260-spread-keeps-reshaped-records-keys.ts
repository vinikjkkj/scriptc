// Corpus 28260: an object spread of a record a reshape built carries the source's undeclared keys, in the source's order.
interface Session { regId: number; prev: number[] }
interface Holder { id: string; session: Session }
function show(tag: string, s: Session): void {
  console.log(tag, Object.keys(s).join(","), JSON.stringify(s));
}
const wide = { savedAt: "a", regId: 1, mid: true, prev: [1], gone: undefined, last: 2 };
const s = wide as unknown as Session;
show("copy", { ...s });
show("override", { ...s, regId: 9 });
show("override-both", { ...s, prev: [7], regId: 8 });
show("member-first", { regId: 5, ...s });
const late = { regId: 2, extraFirst: "x", prev: [2] };
const t = late as unknown as Session;
show("two", { ...s, ...t });
show("two-reversed", { ...t, ...s });
show("same-twice", { ...s, ...s, regId: 3 });
const on: boolean = wide.regId === 1;
show("conditional", { ...s, ...(on ? { prev: [4] } : {}) });
const bare: Session = { regId: 6, prev: [] };
show("plain-source", { ...bare, ...t });
show("plain-source-only", { ...bare });
const nested = { id: "n", session: { note: "in", regId: 4, prev: [4] } };
const h = nested as unknown as Holder;
const h2: Holder = { ...h, session: { ...h.session, regId: 10 } };
console.log("nested", JSON.stringify(h2), JSON.stringify(h));
async function make(from: Session, n: number): Promise<Session> {
  await null;
  return { ...from, regId: n };
}
function build(src: Session): Session {
  const out: Session = { ...src };
  return out;
}
async function main(): Promise<void> {
  show("async", await make(s, 11));
  const u = { regId: 1, other: "o", prev: [1] } as unknown as Session;
  u.regId = 12;
  const v = build(u);
  show("overwritten", v);
  v.regId = 13;
  v.prev.push(2);
  show("source-after", u);
  let many: Session = s;
  for (let i = 0; i < 1000; i++) many = { ...many, regId: i };
  show("loop", many);
  show("source-unchanged", s);
}
void main();
