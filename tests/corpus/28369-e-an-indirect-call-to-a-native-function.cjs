// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// The function taken from the table is a builtin that prints.
'use strict';

const table = { print: console.log, floor: Math.floor };
function conv(x, k) {
  return { v: String(table[k](x)) };
}
const keys = ['floor', 'floor', 'print', 'print', 'print'];

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i], keys[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}
console.log(run([1.5, 1.5, 1.5, 1.5, 1.5]));
