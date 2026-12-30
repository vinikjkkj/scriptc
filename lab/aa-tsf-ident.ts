function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  console.log(a[0] === a[0], a[0] !== a[1]);
}
main();
export {};
