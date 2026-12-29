// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// What the callee captured is part of what its result depends on.
'use strict';

let scale = 2;
const conv = (x) => ({ v: x * scale });
const src = {
  length: 3,
  0: 5,
  get 1() {
    scale = 3;
    return 5;
  },
  2: 5,
};

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}
console.log(run(src));
