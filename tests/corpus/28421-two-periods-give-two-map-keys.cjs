// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// After the loop the results are compared with === and used as Map keys.
// Wrong shortcut caught: the identity of two results of equal elements
'use strict';

function conv(x) {
  return { v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  const at = new Map();
  for (let i = 0; i < out.length; i++) at.set(out[i], i);
  return at.size + ' ' + (out[0] === out[1]) + ' ' + (out[1] === out[3]) + ' ' + [...at.values()].join(',');
}
console.log(run([7, 7, 7, 7]));
