// The same function value may run a second body when it is called with a plain object: what that body writes is older state all the same.
'use strict';

let n = 0;
function f(a) {
  const h = (o) => {
    const k = o.k;
    n++;
    return k + a.length;
  };
  const g = h,
    o = { k: 1 };
  g(o);
  return { v: n };
}
function run() {
  const r = new Array(3);
  for (let i = 0; i < 3; i++) r[i] = f('x');
  console.log(r[0].v, r[1].v, r[2].v);
}
run();
