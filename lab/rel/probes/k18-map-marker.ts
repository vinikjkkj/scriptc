const b = new Uint8Array([10, 20]);
const i = 7;
const m = new Map<number, number>();
m.set(1, b[i]!);
console.log(m.get(1), m.get(1) === undefined);
