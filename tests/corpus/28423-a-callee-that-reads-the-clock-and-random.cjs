// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// Every call reads the high resolution clock and draws a number.
// Wrong shortcut caught: a clock or random source read by the callee
'use strict';

function conv(x) {
  return { at: process.hrtime.bigint(), r: Math.random(), v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  const at = new Set();
  const drawn = new Set();
  for (let i = 0; i < out.length; i++) {
    at.add(out[i].at);
    drawn.add(out[i].r);
  }
  return at.size + ' ' + drawn.size;
}
console.log(run(['t', 't', 't', 't', 't', 't']));
