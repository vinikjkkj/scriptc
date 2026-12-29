// The program ends inside its entry, after the table was filled and before anything could be pinned.
class Table {
  constructor(n) { this.n = n; }
}
const state = { n: 2, self: null };
state.self = state;
for (const name of ["alpha", "beta"]) Table.prototype[name] = function () { return this.n + state.self.n; };
setTimeout(() => console.log("not reached"), 0);
console.log(new Table(1)["alpha"](), new Table(3)["beta"]());
process.exit(0);
