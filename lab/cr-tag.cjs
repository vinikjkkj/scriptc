'use strict';
let n = 0;
function id(v) { return v; }
const H = id({ get [Symbol.toStringTag]() { n++; return 'T'; } });
function conv(a) {
  const x = Object.prototype.toString.call(H);
  return { v: String(x) + a };
}
function run() {
  const r = new Array(3);
  for (let i = 0; i < 3; i++) r[i] = conv('s');
  console.log(r[0].v, r[1].v, r[2].v, n);
}
run();
