class Counter {
  n = 0;
  step(): number {
    this.n += 1;
    return this.n;
  }
  twice(): number {
    return this.step() + this.step();
  }
}
const c = new Counter();
console.log(c.twice());
(c as any).step = function (): number {
  return 100;
};
console.log(c.twice(), c.n);
