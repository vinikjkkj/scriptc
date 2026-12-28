class S extends Set { has(k) { return "sub " + super.has(k); } }
class M extends Map { get(k) { return "sub " + super.get(k); } }
function has(x, k) { return x.has(k); }
function get(x, k) { return x.get(k); }
console.log(String(has(new S(["a"]), "a")), String(get(new M([["a", 1]]), "a")));
