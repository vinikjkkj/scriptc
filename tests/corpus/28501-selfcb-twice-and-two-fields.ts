// One closure capturing its owner twice, and one closure sitting in two fields: the count is of references, not of fields.
class Twice {
  f: any;
  n: number;
  constructor(n: number) {
    this.n = n;
    const me: Twice = this;
    this.f = () => this.n + me.n;
  }
}
class Both {
  a: any;
  b: any;
  n: number;
  constructor(n: number) {
    this.n = n;
    const h = () => this.n * 3;
    this.a = h;
    this.b = h;
  }
}
const kept: any[] = [];
let sum = 0;
for (let i = 0; i < 1500; i++) {
  const t = new Twice(i);
  const b = new Both(i);
  sum += t.f() + b.a() + b.b();
  if (i % 500 === 1) kept.push(t.f, b.b);
}
console.log(sum, kept.map((k) => k()).join());
