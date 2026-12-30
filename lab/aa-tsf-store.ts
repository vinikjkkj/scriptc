function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  const x = { v: 5 };
  a[1] = x;
  console.log(a[1] === x, a[1].v);
  x.v = 6;
  console.log(a[1].v);
}
main();
export {};
