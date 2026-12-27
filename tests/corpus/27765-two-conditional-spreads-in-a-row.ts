// Two conditional spreads: disjoint keys, then a key both carry.
const one = { x: 1, y: 2 };
const two = { p: 3, q: 4 };
function show(o: object): void {
  console.log(Object.keys(o).join(","), JSON.stringify(o));
}
for (const first of [true, false]) {
  for (const second of [true, false]) {
    show({ a: 0, ...(first ? one : {}), ...(second ? two : {}), z: 3 });
    show({ a: 0, ...(first ? { x: 1 } : {}), ...(second ? { p: 2 } : {}), z: 3 });
    show({ b: 0, ...(first ? { x: 1, m: 2 } : {}), ...(second ? { n: 3, x: 4 } : {}), z: 3 });
  }
}
