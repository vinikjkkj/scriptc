// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// A function field whose captured variable is written.
'use strict';

function conv(x) {
  let n = 0;
  return { v: x, next: () => ++n };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  console.log(out[0].next(), out[1].next(), out[0].next());
}
run(['c', 'c']);
