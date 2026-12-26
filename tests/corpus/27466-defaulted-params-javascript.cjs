// A default types a JavaScript parameter, but promises nothing about the callers: null and other kinds pass through, as in Node.
const v = JSON.parse('[null,"str",0,{"a":"A","d":{"k":"K"},"l":[null]},{}]');
function f(a = 1) { const x = a; const y = a + 1; console.log("f", x, y, typeof x); return a; }
f(v[0]); f(v[1]); console.log(f(v[2]), f());
function g({ a = 1, d: { k = 2 } = {}, l: [z = 3] = [] } = {}) { const c = a; console.log("g", c, typeof c, k, z, a + 1); }
g(v[3]); g(v[4]); g(); g(undefined); g({ a: "lit" });
try { g(null); } catch (e) { console.log("null", e instanceof TypeError); }
class K { constructor(size = 4) { this.size = size; } m(b = true, { s = "s" } = {}) { console.log("m", this.size, b, s); } }
new K().m(); new K(v[1]).m(v[0], v[3]); new K(v[0]).m(v[2], { s: 5 });
const arrow = (n = 1, { p = 2 } = {}) => console.log("arrow", n, p);
arrow(); arrow(v[1], { p: v[0] });
async function as({ t = 1 } = {}, u = "u") { await null; console.log("async", t, u); }
function* gen({ i = 0 } = {}, step = 1) { yield i; yield step; }
as(v[0] ?? { t: v[1] }, v[0]).then(() => console.log("gen", [...gen({ i: v[1] }, v[0])].join()));
const w = JSON.parse('[null,[],["a"],[null,2]]');
function arr([a = 1, b = 2] = []) { console.log("arr", a, b, typeof a); }
arr(); arr(w[1]); arr(w[2]); arr(w[3]); try { arr(w[0]); } catch (e) { console.log("null", e instanceof TypeError); }
function lit([x = 5] = [], { y = "d" } = {}) { console.log(x + 1, y.length); }
lit(); lit([1], { y: "abc" });
function plain(a = 1, s = "x", b = true) { console.log("plain", a, s, b, typeof a, typeof s); }
function local(a = 1) { const x = a; const y = a + 1; console.log("local", x, y, typeof x); return a; }
function solo(a = 1) { console.log("solo", a, typeof a); }
function kept(n = 1) { return n * 2; }
plain(); plain(v[0], v[2], v[1]); plain(v[1], v[0], v[0]);
local(v[0]); local(v[1]); console.log(local(v[2]), local());
solo(); solo(2); solo(null); solo("str");
console.log(kept(), kept(4), kept(undefined));
function boxed(a = 1) { return "boxed " + a + " " + typeof a; }
const box = { boxed };
console.log(box.boxed(), box.boxed(v[0]), box.boxed(v[1]));
class Base { m(a = 1) { return "Base " + a + " " + typeof a; } }
class Derived extends Base { m(a = 2) { return "Derived " + a + " " + super.m(a); } }
for (const o of [new Base(), new Derived()]) console.log(o.m(), o.m(v[0]), o.m(v[1]), o.m(5));
