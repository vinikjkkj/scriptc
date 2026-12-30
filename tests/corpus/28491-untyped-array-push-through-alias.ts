const a = [];
a.push({ v: 0, w: "x0" });
a.push({ v: 1, w: "x1" });
const b = a;
b.push({ v: 7, w: "y" });
console.log(a.length, a[2].v, b[0] === a[0]);
a[1] = { v: 5, w: "z" };
console.log(b[1].v, b[1].w);
export {};
