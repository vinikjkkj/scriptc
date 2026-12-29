// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// Two hints equal in the property the first call read and different in one read on another path.
'use strict';

function conv(x, h) {
  if (h.wide) return { v: x + 'w' + h.bytes };
  return { v: x + 'n' };
}
const hints = [
  { wide: false, bytes: 1 },
  { wide: false, bytes: 2 },
  { wide: true, bytes: 4 },
  { wide: true, bytes: 8 },
];

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i], hints[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}
console.log(run(['k', 'k', 'k', 'k']));
