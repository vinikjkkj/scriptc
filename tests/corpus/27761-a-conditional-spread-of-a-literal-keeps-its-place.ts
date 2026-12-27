// `...(c ? { k: v } : {})` puts its keys where the spread is written, with one property or several, and with both arms.
function show(o: object): void {
  console.log(Object.keys(o).join(","), JSON.stringify(o));
}
for (const on of [true, false]) {
  show({ ...(on ? { x: 1, y: "two" } : {}), a: 0, z: 3 });
  show({ b: 0, ...(on ? { x: 1 } : {}), c: 3 });
  show({ d: 0, e: 3, ...(on ? { x: 1, y: 2 } : {}) });
  show({ f: 0, ...(on ? {} : { x: 1 }), g: 3 });
}
function both(on: boolean): void {
  const built: { a: number; x?: number; p?: number; z: number } = { a: 0, ...(on ? { x: 1 } : { p: 2 }), z: 3 };
  console.log(Object.keys(built).join(","), JSON.stringify(built));
}
both(true);
both(false);
