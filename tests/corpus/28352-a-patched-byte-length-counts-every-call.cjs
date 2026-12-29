// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// A replaced builtin static is user code.
'use strict';

let calls = 0;
const plain = Buffer.byteLength;
Buffer.byteLength = function (s, e) {
  calls++;
  return plain(s, e);
};
function conv(x) {
  return { v: Buffer.byteLength(x, 'utf8') };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}
console.log(run(['ab', 'ab', 'ab']));
console.log(calls);
