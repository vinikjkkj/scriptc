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
  return out.map((r) => r.v).join(';');
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'b']), serial);
