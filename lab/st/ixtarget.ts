interface Session { regId: number; prev: number[] }
const s = { a: 1, regId: 6, prev: [6], b: 2 } as unknown as Session;
const r: Record<string, unknown> = { ...s };
console.log(Object.keys(r).join(","), JSON.stringify(r));
const o: Record<string, unknown> = { z: 0, ...s, y: 1 };
console.log(Object.keys(o).join(","), JSON.stringify(o));
