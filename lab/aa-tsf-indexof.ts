function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  console.log(a.indexOf(a[1]), a.includes(a[0]), a.indexOf(a[0]));
}
main();
export {};
