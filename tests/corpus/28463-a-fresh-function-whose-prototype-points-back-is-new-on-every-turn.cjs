// The callee makes a function at each call, one with a prototype that names it.
'use strict';

function field(x) {
  const made = function () {
    return x;
  };
  made.prototype.constructor = made;
  made.mark = x;
  return { f: made, v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = field(src[i]); // call
  let s = '';
  for (let i = 2; i < out.length; i++) {
    s += (out[i].f === out[i - 2].f) + ',' + out[i].v + ';';
  }
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b']));
