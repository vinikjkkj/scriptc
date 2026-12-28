// Pairs a struct layout cannot serve (two narrowings of one shape, a chain, a class source) stay the stored object.
interface Full {
  id: string;
  a: number;
  b: number;
}
interface OnlyA {
  id: string;
  a: number;
}
interface OnlyB {
  id: string;
  b: number;
}
const fulls = new Map<string, Full>();
fulls.set("k", { id: "k", a: 1, b: 2 });
function asA(): OnlyA | null {
  const r = fulls.get("k");
  if (!r) return null;
  return r;
}
function asB(): OnlyB | null {
  const r = fulls.get("k");
  if (!r) return null;
  return r;
}
const x = asA();
const y = asB();
const f = fulls.get("k");
if (x && y && f) {
  x.a = 10;
  y.b = 20;
  console.log(f.a, f.b, JSON.stringify(x), JSON.stringify(y));
  console.log(Object.keys(x).join(), Object.keys(y).join(), "b" in x, "a" in y);
}

interface Deep {
  name: string;
  x: number;
  y: number;
}
interface Mid {
  name: string;
  x: number;
}
interface Top {
  name: string;
}
const deeps: Deep[] = [{ name: "n", x: 3, y: 4 }];
function mid(): Mid {
  return deeps[0]!;
}
function top(m: Mid): Top {
  return m;
}
const md = mid();
const tp = top(md);
md.name = "renamed";
console.log(tp.name, deeps[0]!.name, JSON.stringify(tp), JSON.stringify(md));

class Item {
  id: string;
  seen: number;
  constructor(id: string) {
    this.id = id;
    this.seen = 0;
  }
}
interface HasId {
  id: string;
}
const items: Item[] = [new Item("i1")];
function first(): HasId {
  return items[0]!;
}
const h = first();
items[0]!.id = "i2";
items[0]!.seen = 5;
console.log(h.id, JSON.stringify(h), Object.keys(h).join());
