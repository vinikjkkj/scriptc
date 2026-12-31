class Counter {
  n = 0;
  step(): number {
    this.n += 1;
    return this.n;
  }
}
const c = new Counter();
console.log(c.step());
(Counter.prototype as any).step = function (): number {
  return 100;
};
console.log(c.step(), c.n);
