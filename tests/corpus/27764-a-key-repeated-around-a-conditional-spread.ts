// A key a conditional source repeats keeps its FIRST position and takes the LAST value: where it is written again after the
// spread, the order depends on the condition.
const extra = { x: 1, y: 2 };
function show(o: object): void {
  console.log(Object.keys(o).join(","), Object.values(o).join(","), JSON.stringify(o));
}
for (const on of [true, false]) {
  show({ y: 0, b: 0, ...(on ? extra : {}), c: 3 });
  show({ b: 0, ...(on ? extra : {}), n: 1, x: 7 });
  show({ b: 0, ...(on ? extra : {}), n: 1, x: 7, y: 8 });
}
