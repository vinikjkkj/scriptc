// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// A push into a module array is a write.
'use strict';

const log = [];
function conv(x) {
  log.push(x);
  return { v: x };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}
console.log(run(['q', 'q', 'q']));
console.log(log.length);
