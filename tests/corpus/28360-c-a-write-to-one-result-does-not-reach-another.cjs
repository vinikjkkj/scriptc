// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// A result written after the loop.
'use strict';

function conv(x) {
  return { v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  out[0].v = 'changed';
  console.log(out[0].v, out[1].v);
}
run(['s', 's']);
