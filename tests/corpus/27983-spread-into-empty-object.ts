// `{ ...o }` into an empty literal copies own members in Node's order, runs getters when there are any, and shares nothing but the values.
function spread(o: any): any {
  return { ...o };
}
function show(x: any): void {
  console.log(Object.keys(x).join(","), JSON.stringify(x));
}
const plain: any = JSON.parse('{"b":1,"a":"two","10":true,"2":null,"c":{"d":[1,2]},"-1":0,"01":5}');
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

const built: any = {};
for (let i = 0; i < 40; i += 1) built["k" + i] = i;
built[7] = "seven";
const big = spread(built);
show(big);
console.log(big.k39, big["7"], Object.keys(big).length);

let reads = 0;
const getter: any = { first: 1 };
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

const nullProto: any = Object.create(null);
nullProto.x = 1;
const n = spread(nullProto);
show(n);
console.log(Object.getPrototypeOf(n) === Object.prototype);

const child: any = Object.create({ inherited: 1 });
child.own = 2;
show(spread(child));

let total = 0;
for (let i = 0; i < 3000; i += 1) {
  const row = spread(plain);
  row.a = "r" + i;
  total += row.a.length + Object.keys(row).length;
}
console.log(total);
