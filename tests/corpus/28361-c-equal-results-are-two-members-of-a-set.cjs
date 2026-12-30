// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// The results are used as Set and Map keys.
'use strict';

function conv(x) {
  return { v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const set = new Set();
  const map = new Map();
  for (let i = 0; i < out.length; i++) {
    set.add(out[i]);
    map.set(out[i], i);
  }
  console.log(set.size, map.size);
}
run([1, 1, 1]);
