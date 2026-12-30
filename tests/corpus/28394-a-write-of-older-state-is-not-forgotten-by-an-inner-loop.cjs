// The callee reads module state, then runs a function that changes it and runs a loop of equal calls of its own.
'use strict';

let s = 0;
function same(a) {
  return { value: a };
}
function inner() {
  s++;
  const out = new Array(2);
  for (let i = 0; i < 2; i++) out[i] = same('y' + i);
}
let hook = inner;
function conv(a) {
  const value = a + s;
  hook();
  return { value };
}
function run() {
  const out = new Array(3);
  for (let i = 0; i < 3; i++) out[i] = conv('x');
  console.log(out[0].value, out[1].value, out[2].value, s);
}
run();
