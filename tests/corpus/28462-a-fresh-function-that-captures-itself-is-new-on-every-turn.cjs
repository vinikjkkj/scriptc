// The callee makes a function at each call, one that captures itself.
'use strict';

function field(x) {
  const self = function () {
    return self;
  };
  return { f: self, v: x };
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
