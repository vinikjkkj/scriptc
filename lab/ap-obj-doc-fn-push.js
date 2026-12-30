/** @param {{v:number}[]} p */
function f(p) { p.push({ v: 2 }); }
function main() {
  const a = [];
  a.push({ v: 1 });
  f(a);
  console.log(a.length, JSON.stringify(a));
}
main();
