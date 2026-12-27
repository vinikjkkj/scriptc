interface Narrow { ids: string[]; meta: { hits: number }; rows: { n: number }[] }
interface Wide extends Narrow { exp: number }
const TEXT = '{"ids":["a"],"meta":{"hits":1},"rows":[{"n":1}],"exp":9}';
function check(tag: string, v: Narrow, v2: Narrow, w: Wide): void {
  console.log(tag, "identity", v.ids === v.ids, v.ids === v2.ids, v.ids === w.ids, v.meta === v.meta, v.meta === w.meta);
  console.log(tag, "elem identity", v.rows === v.rows, v.rows[0] === v.rows[0], v.rows[0] === w.rows[0]);
  v.ids.push("p");
  console.log(tag, "push view", v.ids.length, v2.ids.length, w.ids.length, w.ids.join("+"));
  w.ids.push("o");
  console.log(tag, "push orig", v.ids.length, v2.ids.length, v.ids.join("+"));
  v.ids[0] = "s";
  console.log(tag, "store view", v.ids[0], w.ids[0], v2.ids[0]);
  const held = v.ids;
  w.ids.push("h");
  held.push("i");
  console.log(tag, "held", held.length, w.ids.length, v.ids.join("+"), w.ids.join("+"));
  v.meta.hits = 5;
  console.log(tag, "nested write", w.meta.hits, v.meta.hits, v2.meta.hits);
  const m = v.meta;
  w.meta.hits = 8;
  console.log(tag, "nested read", m.hits, v.meta.hits);
  v.rows[0]!.n = 4;
  v.rows.push({ n: 2 });
  console.log(tag, "rows", w.rows[0]!.n, v.rows[0]!.n, w.rows.length, v.rows.length);
  w.ids = ["n"];
  console.log(tag, "reassigned", v.ids.join("+"), v2.ids.length);
  v.ids = ["q", "r"];
  console.log(tag, "assigned view", w.ids.join("+"), v2.ids.length);
}
const raw: Wide = JSON.parse(TEXT);
const w: Wide = { ids: ["a"], meta: { hits: 1 }, rows: [{ n: 1 }], exp: 9 };
const read = (): Narrow => w;
const v = read();
console.log(raw.exp, JSON.stringify(v));
check("nativeCrossed", v, read(), w);
console.log(JSON.stringify(w));
