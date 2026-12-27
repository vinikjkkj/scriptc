// Both arms carry keys of their own: whichever is spread sits where the spread is written.
const left = { x: 1, y: 2 };
const right = { p: "p", q: "q" };
function show(o: object): void {
  console.log(Object.keys(o).join(","), JSON.stringify(o));
}
for (const on of [true, false]) {
  show({ a: 0, ...(on ? { x: 1 } : { p: 2 }), z: 3 });
  show({ ...(on ? { x: 1, y: 2 } : { p: 3 }), a: 0 });
  show({ b: 0, ...(on ? left : right), c: 3 });
}
