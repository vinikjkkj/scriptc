// 28422 with its results read by an indexed loop, so that the loop is judged by what the callee and the body do.
// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The callee numbers its calls.
// Wrong shortcut caught: a callee with a counter is not a function of its argument
'use strict';

let serial = 0;
function conv(x) {
  return { v: x + serial++ };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let t = '';
  for (let i = 0; i < out.length; i++) t += (i ? ';' : '') + out[i].v;
  return t;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'b']), serial);
