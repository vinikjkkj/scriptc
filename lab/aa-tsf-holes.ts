function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  a[4] = { v: 4 };
  console.log(a.length, a[3], 3 in a, a[4].v);
}
main();
export {};
