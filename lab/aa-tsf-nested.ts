function main() {
  const g = [];
  g.push([1]);
  g[0].push(2);
  console.log(g[0].length, g[0] === g[0]);
}
main();
export {};
