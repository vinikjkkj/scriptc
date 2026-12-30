// The store made through an alias, and by a subclass whose fields add to the base class's.
class Base {
  f: any = null;
  n: number;
  constructor(n: number) {
    this.n = n;
  }
}
class Sub extends Base {
  g: any;
  constructor(n: number) {
    super(n);
    this.g = () => "g" + this.n;
    this.f = () => "f" + this.n;
  }
}
function viaAlias(n: number): Base {
  const o = new Base(n);
  const alias = o;
  alias.f = () => "a" + o.n + alias.n;
  return o;
}
let out = "";
for (let i = 0; i < 1500; i++) {
  const a = viaAlias(i);
  const s: Base = new Sub(i);
  const x = a.f() + s.f() + (s as Sub).g();
  if (i % 400 === 0) out += x + ";";
}
const held: Base[] = [viaAlias(1), new Sub(2)];
console.log(out, held.map((h) => h.f()).join());
