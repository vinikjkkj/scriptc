// `x.has(k)` and `x.get(k)` on a receiver known only at run time: Map, Set, the weak pair, an object with its own method, a class
// instance with its own method, and receivers that have neither.
function has(x, k) {
  return x.has(k);
}
function get(x, k) {
  return x.get(k);
}
function say(label, f) {
  try {
    const r = f();
    console.log(label, typeof r, Object.is(r, -0) ? "-0" : String(r));
  } catch (e) {
    console.log(label, e.constructor.name, e.message);
  }
}

const key = { id: 1 };
const set = new Set();
set.add("a").add(NaN).add(-0).add(key).add(null).add(undefined).add(2n);
const map = new Map();
map.set("a", 1).set(NaN, "nan").set(-0, -0).set(key, "obj").set(null, "null").set(undefined, "undef").set(2n, "big");
const weakSet = new WeakSet();
weakSet.add(key);
const weakMap = new WeakMap();
weakMap.set(key, "weak");
function probe(name, k) {
  say("set has " + name, () => has(set, k));
  say("map has " + name, () => has(map, k));
  say("map get " + name, () => get(map, k));
  say("weakset has " + name, () => has(weakSet, k));
  say("weakmap has " + name, () => has(weakMap, k));
  say("weakmap get " + name, () => get(weakMap, k));
}
probe("a", "a");
probe("b", "b");
probe("NaN", NaN);
probe("0", 0);
probe("-0", -0);
probe("key", key);
probe("twin", { id: 1 });
probe("null", null);
probe("undefined", undefined);
probe("2n", 2n);
probe("1", 1);
probe('"1"', "1");

// The same collection object is seen through the untyped receiver after a write through the typed one.
set.add("late");
map.set("late", 7);
map.delete("a");
say("late set", () => has(set, "late"));
say("late map", () => get(map, "late"));
say("gone map", () => has(map, "a"));

// Own methods of an object and of a class instance are the ones that run.
const own = { has: (k) => "own has " + k, get: (k) => "own get " + k };
class Box {
  constructor(tag) {
    this.tag = tag;
  }
  has(k) {
    return this.tag + " has " + k;
  }
  get(k) {
    return this.tag + " get " + k;
  }
}
class Sub extends Box {
  has(k) {
    return "sub, then " + super.has(k);
  }
}
for (const [name, x] of [["own", own], ["box", new Box("box")], ["sub", new Sub("sub")]]) {
  say(name + " has", () => has(x, "k"));
  say(name + " get", () => get(x, "k"));
}
own.has = () => "replaced";
say("own replaced", () => has(own, "k"));

// Receivers with no such member.
say("set get", () => get(set, "a"));
say("plain has", () => has({}, "a"));
say("plain get", () => get({}, "a"));
say("undefined has", () => has(undefined, "a"));
say("null get", () => get(null, "a"));
say("number has", () => has(5, "a"));
say("string get", () => get("s", "a"));
say("array has", () => has([1], 0));

// The argument of a call on a missing receiver is not evaluated.
let evaluated = 0;
function arg() {
  evaluated += 1;
  return "a";
}
function withArg(x) {
  return x.has(arg());
}
say("set with effect", () => withArg(set));
say("nullish with effect", () => withArg(undefined));
console.log("evaluated", evaluated);
