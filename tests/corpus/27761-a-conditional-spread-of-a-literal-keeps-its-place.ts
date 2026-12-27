// `...(c ? { k: v } : {})` and its `undefined` / `null` arms put their keys where the spread is written.
function show(o: object): void {
  console.log(Object.keys(o).join(","), JSON.stringify(o));
}
for (const on of [true, false]) {
  show({ ...(on ? { x: 1, y: "two" } : {}), a: 0, z: 3 });
  show({ a: 0, ...(on ? { x: 1 } : {}), z: 3 });
  show({ a: 0, z: 3, ...(on ? { x: 1, y: 2 } : {}) });
  show({ b: 0, ...(on ? { x: 1 } : undefined), c: 3 });
  show({ d: 0, ...(on ? { x: 1 } : null), e: 3 });
  show({ f: 0, ...(on ? null : { x: 1 }), g: 3 });
}
