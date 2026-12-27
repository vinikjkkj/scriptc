interface Narrow { seen: Map<string, number>; tags: Set<string>; at: Date; ids: string[] }
interface Wide extends Narrow { exp: number }
const base: { ids: string[]; exp: number } = JSON.parse('{"ids":["a"],"exp":9}');
const w: Wide = { ids: base.ids, exp: base.exp, seen: new Map<string, number>(), tags: new Set<string>(), at: new Date(1000) };
const store = new Map<string, Wide>();
store.set("k", w);
const read = (): Narrow => store.get("k")!;
const v = read();
const v2 = read();
console.log("identity", v === v2, v.seen === v.seen, v.seen === w.seen, v.tags === w.tags, v.at === w.at, v.ids === w.ids);
v.seen.set("x", 1);
v.tags.add("t");
v.at.setTime(2000);
console.log("through view", w.seen.size, v2.seen.size, w.tags.size, v2.tags.size, w.at.getTime(), v2.at.getTime());
w.seen.set("y", 2);
w.tags.add("u");
w.at.setTime(3000);
v.ids.push("p");
console.log("through orig", v.seen.size, v.tags.size, v.at.getTime(), w.ids.length, v2.ids.length);
w.seen = new Map<string, number>();
console.log("reassigned", v.seen.size, v2.seen.size);
