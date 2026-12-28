class S extends Set { has(k) { return !super.has(k); } }
class M extends Map { get(k) { return [super.get(k)]; } }
function has(x, k) { return x.has(k); }
function get(x, k) { return x.get(k); }
console.log(String(has(new S(), "a")));
const m = new M();
m.set("a", 1);
console.log(String(get(m, "a")));
