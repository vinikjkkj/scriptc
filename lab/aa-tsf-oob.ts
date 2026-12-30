function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  console.log(a[5], a[-1], a.length);
  console.log(a['1'].v, a['length']);
}
main();
export {};
