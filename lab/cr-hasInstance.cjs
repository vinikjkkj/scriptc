'use strict';
let n = 0;
function id(v) { return v; }
const K = id({ [Symbol.hasInstance](v) { n++; return true; } });
function conv(a) {
  const x = a instanceof K;
  return { v: String(x) + a };
}
function run() {
  const r = new Array(3);
  for (let i = 0; i < 3; i++) r[i] = conv('s');
  console.log(r[0].v, r[1].v, r[2].v, n);
}
run();
