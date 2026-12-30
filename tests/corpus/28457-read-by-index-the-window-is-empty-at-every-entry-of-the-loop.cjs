// 28437 with its results read by an indexed loop, so that the loop is judged by what the callee and the body do.
// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The loop is entered twice by one call of its function, with the module state changed between.
// Wrong shortcut caught: a result kept from an earlier entry of the loop in the same activation
'use strict';

let unit = 0;
function conv(x) {
  return { v: x + unit };
}
function run(src) {
  let s = '';
  for (let j = 0; j < 2; j++) {
    unit = j;
    const out = new Array(src.length);
    for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
    for (let i = 0; i < out.length; i++) s += (i ? ',' : '') + out[i].v;
    s += ';';
  }
  return s;
}
console.log(run(['x', 'x', 'x']));
