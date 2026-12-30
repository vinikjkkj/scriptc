// A field overwritten or cleared before the owner dies: only what is still held counts.
class Cmd {
  resolve: any;
  reject: any;
  n: number;
  constructor(n: number) {
    this.n = n;
    this.resolve = () => this.n + 1;
    this.reject = () => this.n + 2;
  }
}
const kept: any[] = [];
let sum = 0;
for (let i = 0; i < 1500; i++) {
  const c = new Cmd(i);
  const first = c.resolve;
  if (i % 3 === 0) c.resolve = (v: number) => v;
  if (i % 3 === 1) c.reject = undefined;
  if (i % 3 === 2) {
    c.resolve = null;
    c.reject = "text";
  }
  sum += first() + (typeof c.reject === "function" ? c.reject() : 0);
  if (i % 600 === 0) kept.push(first);
}
console.log(sum, kept.map((k) => k()).join());
