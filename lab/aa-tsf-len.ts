function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  const b = a;
  b.push({ v: 7 });
  console.log(a.length, a[2].v, b[0] === a[0]);
}
main();
export {};
