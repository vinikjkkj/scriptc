// The shape of a padded statement: its real values first, all different, then a long tail that repeats. A loop that stops looking at the front
// has to look again for the tail.
'use strict';

function conv(x) {
  return { v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i].v + ';';
  return s;
}
const params = [];
for (let i = 0; i < 20; i++) params.push('value ' + i);
for (let i = 0; i < 100; i++) params.push(null, 0);
console.log(run(params));
