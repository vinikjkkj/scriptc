'use strict';
let n = 0;
function id(v) { return v; }
const H = id({ valueOf() { n++; return 3; } });
function conv(a) {
  const x = Math.floor(H) + Math.max(H, 1);
  return { v: String(x) + a };
}
function run() {
  const r = new Array(3);
  for (let i = 0; i < 3; i++) r[i] = conv('s');
  console.log(r[0].v, r[1].v, r[2].v, n);
}
run();
