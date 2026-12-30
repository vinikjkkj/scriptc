// 28425 with its results read by an indexed loop, so that the loop is judged by what the callee and the body do.
// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// Elements equal as text and different in kind, with period one and two.
// Wrong shortcut caught: 1n, 1 and '1' print alike and are three kinds
'use strict';

function conv(x) {
  return { v: typeof x + ':' + x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let t = '';
  for (let i = 0; i < out.length; i++) t += (i ? ';' : '') + out[i].v;
  return t;
}
console.log(run([1, 1n, '1', 1n, 1, 1, 1n, 1n, true, 'true']));
