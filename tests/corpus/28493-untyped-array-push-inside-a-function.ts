const a = [];
a.push({ v: 0, w: "x0" });
a.push({ v: 1, w: "x1" });
function add(x: { v: number; w: string }[]): void {
  x.push({ v: 7, w: "y" });
}
add(a);
console.log(a.length, a[2].v);
export {};
