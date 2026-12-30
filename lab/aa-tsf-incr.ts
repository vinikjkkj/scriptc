function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  a[0].v++;
  console.log(a[0].v);
}
main();
export {};
