function main() {
  const a = [];
  a.push({ v: 0 });
  a.push({ v: 1 });
  for (const k in a) console.log(k, a[k].v);
}
main();
export {};
