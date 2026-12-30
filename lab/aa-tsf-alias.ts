function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  const e = a[0];
  e.v = 9;
  console.log(a[0].v, e.v);
}
main();
export {};
