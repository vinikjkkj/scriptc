// entries(), keys(), values() and iteration of a URLSearchParams reached through 'unknown': live iterators, as Node's.
const box = (v: unknown): any => v;
const params = new URLSearchParams("a=1&b=2&a=3");
const p = box(params);

for (const [k, v] of p) console.log("of", k, v);
for (const k of p.keys()) console.log("key", k);
for (const v of p.values()) console.log("value", v);
console.log(JSON.stringify([...p]), JSON.stringify([...p.entries()]), JSON.stringify([...p.values()]));
console.log(JSON.stringify(Array.from(p as unknown as Iterable<string[]>)));

const name: string = "key" + "s";
const it = p[name]();
console.log(it);
console.log(JSON.stringify(it.next()));
console.log(it);
params.append("late", "x");
console.log(JSON.stringify(it.next()), JSON.stringify(it.next()), JSON.stringify(it.next()), JSON.stringify(it.next()));
params.append("after", "y");
console.log(JSON.stringify(it.next()), JSON.stringify(it.next()));
const entriesName: string = "entr" + "ies";
console.log(p[entriesName]());
console.log(box(new URLSearchParams())[name]());
console.log(box(new URL("http://h/?q=1")) instanceof URL, box(1) instanceof URL);

let turns = 0;
for (const [k] of p) {
  if (turns === 0) params.delete("b");
  turns++;
  console.log("live", k);
}
const entries = p.entries;
console.log(typeof entries, typeof p.keys, typeof it.next);
