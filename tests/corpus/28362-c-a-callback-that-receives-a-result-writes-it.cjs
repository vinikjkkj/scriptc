// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// A result handed to code of the program.
'use strict';

function conv(x) {
  return { v: x, n: 0 };
}
function run(src, cast) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  for (let i = 0; i < out.length; i++) cast(out[i]);
  return out.map((r) => r.v + r.n).join(',');
}
console.log(
  run(['a', 'a'], (r) => {
    r.n++;
    r.v += '!';
  }),
);
