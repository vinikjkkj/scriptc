// The entry throws half way and a listener takes the throw: the program runs on with the bindings it had assigned and the prototype table it
// had started to fill. Members replaced afterwards are collected, and the exit audit of the sanitized lane finds nothing left.
class Table {
  constructor(n) { this.n = n; }
}
const before = { n: 4, self: null };
before.self = before;
function make(i) {
  const ring = { buf: Buffer.alloc(1024 * 1024, i & 255), self: null };
  ring.self = ring;
  return function () { return this.n + ring.self.buf[1]; };
}
let sum = 0;
let i = 0;
const names = ["alpha", "beta"];
function batch() {
  for (let k = 0; k < 200; k++, i++) {
    const name = names[i % 2];
    Table.prototype[name] = make(i);
    sum += new Table(before.self.n)[name]();
  }
  if (i < 2000) setTimeout(batch, 0);
  else console.log(sum, before.self === before, process.resourceUsage().maxRSS < 1.0e6);
}
process.on("uncaughtException", (e) => {
  console.log("caught", e.message);
});
for (const name of names) Table.prototype[name] = make(0);
setTimeout(batch, 0);
if (before.n > 3) throw new Error("half way");
const after = { n: 1 };
console.log("not reached", after.n);
