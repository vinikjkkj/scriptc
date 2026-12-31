class Counter {
  constructor() { this.n = 0; }
  step() { this.n += 1; return this.n; }
  twice() { return this.step() + this.step(); }
}
const c = new Counter();
console.log(c.twice());
c.step = function () { return 100; };
console.log(c.twice(), c.n);
