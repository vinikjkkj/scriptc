// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// The same hint object, mutated while the loop runs: its read properties are part of the key.
'use strict';

const hint = { type: 3, flags: 0 };
function conv(x, h) {
  return { v: x + '/' + h.type + '/' + h.flags };
}
const src = {
  length: 3,
  0: 'a',
  get 1() {
    hint.type = 8;
    return 'a';
  },
  get 2() {
    hint.flags = 32;
    return 'a';
  },
};

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i], hint);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}
console.log(run(src));
