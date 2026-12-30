function main() {
  const small = [];
  for (let i = 0; i < 1000; i++) small.push({ v: i % 7, w: "x" + i });
  const big = [];
  for (let i = 0; i < 4000; i++) big.push({ v: i % 7, w: "x" + i });
  let sum = 0;
  let ts = 1e12;
  let tb = 1e12;
  for (let round = 0; round < 5; round++) {
    let t = performance.now();
    for (let r = 0; r < 4000; r++) sum += small[r % 1000].v;
    ts = Math.min(ts, performance.now() - t);
    t = performance.now();
    for (let r = 0; r < 4000; r++) sum += big[r % 4000].v;
    tb = Math.min(tb, performance.now() - t);
  }
  // A read that copies the array costs four times as much on the big one; an element read costs the same.
  console.log(sum, small.length, big.length, tb < ts * 2.5 + 2);
}
main();
