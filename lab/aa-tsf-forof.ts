function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  for (const e of a) e.v += 10;
  console.log(a[0].v, a[1].v);
}
main();
export {};
