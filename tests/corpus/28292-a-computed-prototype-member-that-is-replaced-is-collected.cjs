// The table behind a class's computed prototype members is assigned once and lives until exit; what it holds is replaceable, and a replaced
// function with the ring it captured is collected while the program runs.
class Table {
  constructor(n) { this.n = n; }
}
const names = ["alpha", "beta", "gamma"];
function make(i) {
  const ring = { buf: Buffer.alloc(1024 * 1024, i & 255), self: null };
  ring.self = ring;
  return function () { return this.n + ring.self.buf[1]; };
}
for (const name of names) Table.prototype[name] = make(0);
let sum = 0;
let i = 0;
function batch() {
  for (let k = 0; k < 200; k++, i++) {
    const name = names[i % 3];
    Table.prototype[name] = make(i);
    sum += new Table(1)[name]();
  }
  if (i < 3000) setTimeout(batch, 0);
  else console.log(sum, new Table(2)["alpha"](), Object.keys(Table.prototype).join(), process.resourceUsage().maxRSS < 1.0e6);
}
setTimeout(batch, 0);
