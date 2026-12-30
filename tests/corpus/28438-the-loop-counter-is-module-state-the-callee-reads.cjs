// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The counter is a module variable and the callee reads it.
// Wrong shortcut caught: the loop's own counter is taken for something the callee cannot read
'use strict';

let i = 0;
function conv(x) {
  return { v: x + i };
}
function run(src) {
  const out = new Array(src.length);
  for (i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  return out.map((r) => r.v).join(',');
}
console.log(run(['x', 'x', 'x']));
