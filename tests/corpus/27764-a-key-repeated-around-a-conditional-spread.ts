// A key a conditional spread repeats keeps its FIRST position and takes the LAST value written.
const extra = { x: 1, y: 2 };
function show(o: object): void {
  console.log(Object.keys(o).join(","), JSON.stringify(o));
}
for (const on of [true, false]) {
  // written before the spread
  show({ x: 0, a: 0, ...(on ? { x: 9 } : {}), z: 3 });
  show({ y: 0, b: 0, ...(on ? extra : {}), c: 3 });
  // written again after the spread
  show({ a: 0, ...(on ? { x: 9 } : {}), m: 1, x: 7 });
  show({ b: 0, ...(on ? extra : {}), n: 1, y: 7 });
}
