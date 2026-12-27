// `...(c ? source : {})` puts the source's keys where the spread is written: first, middle, last and twice.
const extra = { x: 1, y: "two" };
const more = { p: 3 };
function show(o: object): void {
  console.log(Object.keys(o).join(","), JSON.stringify(o));
}
for (const on of [true, false]) {
  show({ ...(on ? extra : {}), a: 0, z: 3 });
  show({ b: 0, ...(on ? extra : {}), c: 3 });
  show({ d: 0, e: 3, ...(on ? extra : {}) });
  show({ f: 0, ...(on ? {} : extra), g: 3 });
}
