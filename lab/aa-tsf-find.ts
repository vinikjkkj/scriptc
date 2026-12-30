function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  const f = a.find((e) => e.v === 1);
  if (f) f.v = 30;
  console.log(a[1].v);
}
main();
export {};
