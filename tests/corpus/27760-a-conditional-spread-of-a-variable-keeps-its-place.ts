// `...(c ? source : {})` puts the source's keys where the spread is written: first, middle and last, for every empty arm.
const extra = { x: 1, y: "two" };
function show(o: object): void {
  console.log(Object.keys(o).join(","), JSON.stringify(o));
}
for (const on of [true, false]) {
  show({ ...(on ? extra : {}), a: 0, z: 3 });
  show({ a: 0, ...(on ? extra : {}), z: 3 });
  show({ a: 0, z: 3, ...(on ? extra : {}) });
  show({ b: 0, ...(on ? extra : undefined), c: 3 });
  show({ d: 0, ...(on ? extra : null), e: 3 });
  show({ f: 0, ...(on ? null : extra), g: 3 });
}
