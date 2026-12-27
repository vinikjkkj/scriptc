// Two conditional spreads of literals in one object, and a conditional source after a property it does not repeat.
const two = { p: 3, q: 4 };
function show(o: object): void {
  console.log(Object.keys(o).join(","), JSON.stringify(o));
}
for (const first of [true, false]) {
  for (const second of [true, false]) {
    show({ a: 0, ...(first ? { x: 1 } : {}), ...(second ? { m: 2 } : {}), z: 3 });
    show({ b: 0, ...(first ? { x: 1 } : {}), n: 5, ...(second ? two : {}), z: 3 });
  }
}
