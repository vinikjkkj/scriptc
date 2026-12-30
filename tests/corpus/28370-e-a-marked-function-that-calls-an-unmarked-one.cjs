// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// The indirect callee is compiled and pure itself, and calls on to one that writes.
'use strict';

let count = 0;
const bump = [
  () => {
    count++;
  },
];
const table = {
  outer: (x) => {
    bump[0]();
    return x + '?';
  },
};
function conv(x) {
  return { v: table['out' + 'er'](x) };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}
console.log(run(['n', 'n', 'n', 'n']));
console.log(count);
