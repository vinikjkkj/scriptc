// `...(c && x)` puts x's keys where the spread is written, for a literal source and for a variable.
const extra = { x: 1, y: "two" };
function show(o: object): void {
  console.log(Object.keys(o).join(","), JSON.stringify(o));
}
for (const on of [true, false]) {
  show({ a: 0, ...(on && { x: 1 }), z: 3 });
  show({ b: 0, ...(on && extra), c: 3 });
  show({ ...(on && extra), d: 0 });
}
