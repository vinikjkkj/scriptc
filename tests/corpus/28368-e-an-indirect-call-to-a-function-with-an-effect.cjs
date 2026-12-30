// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// The callee takes a function from a table by key; that one writes older state.
'use strict';

const log = [];
const table = {
  pure: (x) => x + '.',
  noisy: (x) => {
    log.push(x);
    return x + '!';
  },
};
function conv(x, k) {
  return { v: table[k](x) };
}
const keys = ['pure', 'pure', 'noisy', 'noisy', 'noisy'];

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i], keys[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}
console.log(run(['m', 'm', 'm', 'm', 'm']));
console.log(log.length);
