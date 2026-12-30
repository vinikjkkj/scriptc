function main() {
  const n = [];
  n.push(1);
  n.push(2);
  n[0]++;
  n[1] += 5;
  n[5] = 1;
  console.log(n[0], n[1], n[3], n.length);
}
main();
export {};
