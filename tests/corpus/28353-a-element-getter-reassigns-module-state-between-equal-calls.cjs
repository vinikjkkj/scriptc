// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// Reading the next element runs a getter that changes what the callee reads.
'use strict';

const types = { code: 1 };
function conv(x) {
  return { v: x + types.code };
}
const src = {
  length: 3,
  0: 'a',
  get 1() {
    types.code = 2;
    return 'a';
  },
  2: 'a',
};

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}
console.log(run(src));
