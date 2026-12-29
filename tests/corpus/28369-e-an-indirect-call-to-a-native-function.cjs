// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// The function taken from the table is a builtin that writes an older array.
'use strict';

const log = [];
const table = { keep: log.push.bind(log), floor: Math.floor };
function conv(x, k) {
  return { v: table[k](x) };
}
const keys = ['floor', 'floor', 'keep', 'keep', 'keep'];

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i], keys[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}
console.log(run([1.5, 1.5, 1.5, 1.5, 1.5]));
console.log(log.length);
