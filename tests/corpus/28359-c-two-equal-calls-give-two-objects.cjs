// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// Identity of the results is observed.
'use strict';

function conv(x) {
  return { v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  console.log(out[0] === out[1], out[0] === out[0], out[0].v === out[1].v);
}
run(['s', 's']);
