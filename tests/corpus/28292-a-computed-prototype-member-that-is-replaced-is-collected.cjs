// The table behind a class's computed prototype members is assigned once and lives until exit; what it holds is not. Members installed at the
// start capture 600 megabytes; after the program's loop started they are replaced by computed name and read by call. Then thirty small members
// take each other's place, one a turn, so a collector gets its chances, and new names get 450 megabytes more. Deleting such a member is refused
// by the compiler, so no program can do it. Peak resident memory says whether the first were freed: kept, they put it over a gigabyte.
class Table {
  constructor(n) { this.n = n; }
}
const names = ["alpha", "beta", "gamma"];
class Ring {
  constructor(i, mb) {
    this.buf = Buffer.alloc(mb * 1024 * 1024, i & 255);
    this.self = this;
  }
}
function make(i, mb) {
  const ring = new Ring(i, mb);
  return function () { return this.n + ring.self.buf[1]; };
}
for (const name of names) Table.prototype[name] = make(1, 200);
let sum = 0;
let turns = 0;
function drop() {
  for (const name of names) sum += new Table(1)[name]();
  Table.prototype["alpha"] = make(2, 1);
  Table.prototype["beta"] = null;
  Table.prototype["gamma"] = undefined;
  for (let i = 0; i < 100000; i++) {
    const o = new Ring(i, 0);
    sum += o.self === o ? 1 : 0;
  }
  setTimeout(churn, 0);
}
function churn() {
  Table.prototype["alpha"] = make(2, 20);
  sum += new Table(1)["alpha"]();
  turns++;
  setTimeout(turns < 30 ? churn : fill, 0);
}
function fill() {
  for (const name of ["delta", "epsilon", "zeta"]) Table.prototype[name] = make(3, 150);
  for (const name of ["alpha", "delta", "epsilon", "zeta"]) sum += new Table(2)[name]();
  console.log(sum, new Table(0)["beta"] === null, typeof new Table(0)["gamma"], typeof new Table(0)["alpha"], process.resourceUsage().maxRSS < 9.0e5);
}
setTimeout(drop, 0);
