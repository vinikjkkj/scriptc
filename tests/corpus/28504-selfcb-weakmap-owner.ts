// An owner that keys a WeakMap: the entry goes with it, and a kept owner still finds its entry.
class Cmd {
  resolve: any;
  n: number;
  constructor(n: number) {
    this.n = n;
    this.resolve = () => this.n;
  }
}
const notes = new WeakMap<Cmd, string>();
const kept: Cmd[] = [];
let out = 0;
for (let i = 0; i < 1500; i++) {
  const c = new Cmd(i);
  notes.set(c, "note " + i);
  out += c.resolve() + (notes.get(c) ?? "").length;
  if (i % 500 === 7) kept.push(c);
}
console.log(out, kept.map((c) => notes.get(c) + "/" + c.resolve()).join());
