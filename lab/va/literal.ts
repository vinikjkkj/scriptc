interface Narrow { ids: string[]; meta: { hits: number } }
interface Wide extends Narrow { exp: number }
const raw = (): any => JSON.parse('{"ids":["a"],"meta":{"hits":1},"exp":9}');
function poke(x: any): void {
  x.ids.push("u");
}
const cast: Wide = raw();
console.log(cast.exp);

{
  const w: Wide = { ids: ["a"], meta: { hits: 1 }, exp: 9 };
  const store = new Map<string, Wide>();
  store.set("k", w);
  const read = (): Narrow => store.get("k")!;
  const v = read();
  const v2 = read();
  console.log("literal identity", v === v2, v.ids === v.ids, v.ids === w.ids, v.meta === v.meta, v.meta === w.meta);
  v.ids.push("p");
  console.log("literal push view", v.ids.length, v2.ids.length, w.ids.length, w.ids.join("+"));
  w.ids.push("o");
  console.log("literal push orig", v.ids.length, v2.ids.length, v.ids.join("+"));
  v.ids[0] = "s";
  console.log("literal store view", v.ids[0], w.ids[0], v2.ids[0]);
  const held = v.ids;
  w.ids.push("h");
  held.push("i");
  console.log("literal held", held.length, w.ids.length, v.ids.join("+"), w.ids.join("+"));
  v.meta.hits = 5;
  console.log("literal nested write", w.meta.hits, v.meta.hits, v2.meta.hits);
  w.meta.hits = 6;
  const m = v.meta;
  w.meta.hits = 8;
  console.log("literal nested read", m.hits, v.meta.hits);
  w.ids = ["n"];
  console.log("literal reassigned", v.ids.join("+"), v2.ids.length);
  v.ids = ["q", "r"];
  console.log("literal assigned view", w.ids.join("+"), v2.ids.length);
  console.log("literal json", JSON.stringify(v.ids), JSON.stringify(w.meta));
}
