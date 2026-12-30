// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// A mutable object inside the result.
'use strict';

function conv(x) {
  return { v: Buffer.from(x) };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  out[0].v[0] = 0x7a;
  console.log(out[0].v.toString(), out[1].v.toString());
}
run(['aa', 'aa']);
