function add(x: { v: number }[]) {
  x.push({ v: 7 });
}
function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  add(a);
  console.log(a.length, a[2].v);
}
main();
export {};
