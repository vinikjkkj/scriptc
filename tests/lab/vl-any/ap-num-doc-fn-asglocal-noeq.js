function run() {
  const a = [];
  a.push(1);
  /** @type {number[]} */
  let b = [];
  b = a;
  b.push(2);
  a.push(3);
  console.log(a.length, b.length, JSON.stringify(a));
}
run();
