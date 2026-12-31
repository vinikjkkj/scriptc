interface R { a: number; b?: number; c: number }
const r: R = { a: 1, b: 2, c: 3 };
delete r.b;
r.b = 9;
console.log(Object.keys(r).join(","), JSON.stringify(r));
