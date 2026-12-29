interface Session { regId: number; prev: number[] }
const s = { a: 1, regId: 6, prev: [6], b: 2 } as unknown as Session;
const n: { regId: number } = { ...s };
console.log(Object.keys(n).join(","), JSON.stringify(n));
