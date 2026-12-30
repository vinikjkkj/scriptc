// The callee calls function values: one made by a factory, which writes nothing, and one that counts its own calls.
'use strict';

let n = 0;
const next = () => ++n;
function encoderFor(bytes) {
  return (value) => ({ value: value % 256, length: bytes });
}
function conv(x) {
  if (x > 100) return { value: next(), length: 0 };
  return { ...encoderFor(4)(x), seen: true };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push([out[i].value, out[i].length].join(' '));
  console.log(seen.join('\n'), 'calls', n);
}
run([7, 7, 7, 300, 300, 7, 300, 7]);
