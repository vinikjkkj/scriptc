// A narrowed class keeps a field's overflow entry at the field's own position: the lane fields first, the cold ones (never written by the constructor) right after.
// Both a class with lane fields and one with only cold fields must keep every entry apart, and an unwritten cold field must keep reading as the prototype's value.
class Row {
  constructor(a, b, c, d) {
    this.a = a;
    this.b = b;
    this.c = c;
    this.d = d;
  }
  total() { return this.a + this.b + this.c + this.d; }
  set(k, v) {
    if (k === 0) this.x = v;
    else if (k === 1) this.y = v;
    else if (k === 2) this.z = v;
    else if (k === 3) this.u = v;
    else this.w = v;
  }
}
Row.prototype.x = "px";
Row.prototype.y = "py";
Row.prototype.z = "pz";
Row.prototype.u = undefined;
Row.prototype.w = undefined;

class Bare {
  constructor(tag) { this.tag = tag; }
  set(k, v) {
    if (k === 0) this.p = v;
    else if (k === 1) this.q = v;
    else if (k === 2) this.r = v;
    else this.s = v;
  }
}
Bare.prototype.p = "pp";
Bare.prototype.q = undefined;
Bare.prototype.r = "pr";
Bare.prototype.s = undefined;

const row = (t, o) => console.log(t, o.a, o.b, o.c, o.d, o.x, o.y, o.z, o.u, o.w, Object.keys(o).join(","), JSON.stringify(o));
const bare = (t, o) => console.log(t, o.tag, o.p, o.q, o.r, o.s, Object.hasOwn(o, "p"), Object.hasOwn(o, "s"), Object.keys(o).join(","), JSON.stringify(o));

for (let first = 4; first >= 0; first--) {
  const o = new Row(1, 2, 3, 4);
  row("fresh", o);
  o.set(first, "v" + first);
  row("cold-first", o);
  o.b = "over";
  o.d = -1;
  row("lane-overflow", o);
  o.set((first + 2) % 5, first);
  row("cold-again", o);
}
const late = new Row("s", 2.5, -3, 4294967296);
row("all-overflow", late);
late.set(4, "last");
row("then-cold", late);
console.log(late.total());

for (let first = 3; first >= 0; first--) {
  const o = new Bare("t" + first);
  bare("fresh", o);
  o.set(first, first * 10);
  bare("one", o);
  o.set((first + 1) % 4, undefined);
  bare("two", o);
}
