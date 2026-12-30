function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  a.forEach((e) => { e.v += 100; });
  console.log(a[0].v, a[1].v);
}
main();
export {};
