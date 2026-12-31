class Counter {
  constructor() { this.n = 0; }
  step() { this.n += 1; return this.n; }
}
const c = new Counter();
console.log(c.step());
Counter.prototype.step = function () { return 100; };
console.log(c.step(), c.n);
