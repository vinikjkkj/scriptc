// A literal built from spreads reserves what it needs; growth afterwards and every element must be as before.
const strs: string[] = [];
const nums: number[] = [];
const flags: boolean[] = [];
for (let i = 0; i < 750; i++) { strs.push("s" + i); nums.push(i); flags.push(i % 3 === 0); }
const a = ["head", ...strs];
const b = [-1, ...nums, -2, ...nums, -3];
const c = [...flags, true];
console.log(a.length, a[0], a[750], b.length, b[1], b[751], b[752], b[1502], c.length, c[0], c[750]);
a.push("tail");
b.push(9, 9, 9);
console.log(a.length, a[751], b.length, b[1505]);
const empty: string[] = [];
const d = [...empty];
const e = [...empty, ...empty, "x"];
const f = [...empty, ...["p", "q", "r"], "s", ...empty];
d.push("d");
console.log(d.join(), e.join(), f.join(), f.length);
type P = string | number | null;
const params: P[] = ["id", ...nums.slice(0, 5)];
params.push(null);
console.log(JSON.stringify(params));
const big: number[] = [];
for (let i = 0; i < 9000; i++) big.push(i);
const g = [0, ...big, ...big];
g.push(1);
console.log(g.length, g[9000], g[18000], g[18001]);
