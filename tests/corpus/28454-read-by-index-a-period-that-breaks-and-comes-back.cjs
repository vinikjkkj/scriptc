// 28434 with its results read by an indexed loop, so that the loop is judged by what the callee and the body do.
// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The period is broken twice and returns, with another length the second time.
// Wrong shortcut caught: each element is compared, not only the first period
'use strict';

function conv(x) {
  return { v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let t = '';
  for (let i = 0; i < out.length; i++) t += out[i].v;
  return t;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'c', 'a', 'b', 'a', 'b', 'c', 'a', 'b', 'c', 'a', 'a', 'b', 'c']));
