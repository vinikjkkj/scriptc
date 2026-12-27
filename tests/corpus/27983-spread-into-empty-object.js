// `{ ...o }` into an empty literal copies own members in Node's order, runs getters when there are any, and shares nothing but the values.
function spread(o) {
  return { ...o };
}
function show(x) {
  console.log(Object.keys(x).join(","), JSON.stringify(x));
}
const plain = JSON.parse('{"b":1,"a":"two","10":true,"2":null,"c":{"d":[1,2]},"-1":0,"01":5}');
const copy = spread(plain);
show(copy);
console.log(copy !== plain, copy.c === plain.c, "a" in copy, copy.a);
copy.a = "changed";
copy.z = 1;
delete copy.b;
show(copy);
show(plain);
plain.later = 1;
console.log(copy.later);

const built = {};
for (let i = 0; i < 40; i += 1) built["k" + i] = i;
built[7] = "seven";
const big = spread(built);
show(big);
console.log(big.k39, big["7"], Object.keys(big).length);

let reads = 0;
const getter = { first: 1 };
Object.defineProperty(getter, "second", { get: () => ++reads, enumerable: true });
Object.defineProperty(getter, "hidden", { value: 3, enumerable: false });
getter.third = 3;
const g = spread(getter);
show(g);
console.log(reads, g.second, g.second, g.hidden);

show(spread({}));
show(spread(null));
show(spread(undefined));
show(spread("hi"));
show(spread([4, 5]));

const nullProto = Object.create(null);
nullProto.x = 1;
const n = spread(nullProto);
show(n);
console.log(Object.getPrototypeOf(n) === Object.prototype);

function Base() {
  this.own = 2;
}
Base.prototype.inherited = 1;
const child = new Base();
show(spread(child));

let total = 0;
for (let i = 0; i < 3000; i += 1) {
  const row = spread(plain);
  row.a = "r" + i;
  total += row.a.length + Object.keys(row).length;
}
console.log(total);
