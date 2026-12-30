// A replacement callback is entered by the runtime, not by a call the program spells: it writes older state on every call.
'use strict';

let n = 0;
function f(a) {
  return { v: a.replace('x', () => 'n' + n++) };
}
function run() {
  const r = new Array(3);
  for (let i = 0; i < 3; i++) r[i] = f('x');
  console.log(r[0].v, r[1].v, r[2].v);
}
run();
