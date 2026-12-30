function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  const [p, q] = a;
  p.v = 21;
  console.log(a[0].v, p === a[0], q.v);
}
main();
export {};
