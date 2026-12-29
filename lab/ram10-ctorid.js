class Conn {
  static count = 3;
  static key(a) { return `k:${a}`; }
  constructor() { this.n = 1; }
}
class Other { constructor() { this.n = 2; } }
function probe(c) {
  console.log("twice", c.constructor === c.constructor);
  const a = c.constructor;
  const b = c.constructor;
  console.log("locals", a === b, a !== b);
  console.log("is class", c.constructor === Conn, a === Conn);
  console.log("name", c.constructor.name);
  console.log("static method", c.constructor.key("q"));
  console.log("static field", c.constructor.count);
  Conn.count = 4;
  console.log("after class write", c.constructor.count, a.count);
}
function write(c) {
  c.constructor.tag = 5;
  console.log("tag next read", c.constructor.tag);
  console.log("tag on class", Conn.tag);
}
function count(c) {
  c.constructor.count = 9;
  console.log("field via ctor", c.constructor.count, Conn.count);
}
function set(c) {
  const s = new Set();
  s.add(c.constructor);
  s.add(c.constructor);
  s.add(Conn);
  console.log("set", s.size);
  const m = new Map([[Conn, "conn"]]);
  console.log("map", m.get(c.constructor));
}
const list = [new Conn(), new Other()];
probe(list[0]);
write(list[0]);
count(list[0]);
set(list[0]);
