function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  a[0].v = 3;
  console.log(JSON.stringify(a), a.length);
}
main();
export {};
