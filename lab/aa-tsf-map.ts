function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  const m = a.map((e) => e);
  m[0].v = 11;
  console.log(a[0].v, m[0] === a[0]);
}
main();
export {};
