function main() {
  const a = [];
  a.push({ v: 0 });
  a[4] = { v: 4 };
  console.log(a.length, a[3], 3 in a, a[4].v, a[9], a[-1], a["length"]);
  const b = a;
  b.push({ v: 5 });
  console.log(a.length, a[5].v, b[0] === a[0]);
}
main();
