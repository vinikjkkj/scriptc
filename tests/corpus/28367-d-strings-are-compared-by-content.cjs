// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// Equal text built two ways, and texts that differ after a NUL.
'use strict';

function conv(x) {
  return { v: x.length + ':' + x };
}
const built = ['ab', ['a', 'b'].join(''), 'a' + String.fromCharCode(98), 'a\u0000b', 'a\u0000c', 'a'];

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(JSON.stringify(out[i].v));
  return seen.join(',');
}
console.log(run(built));
