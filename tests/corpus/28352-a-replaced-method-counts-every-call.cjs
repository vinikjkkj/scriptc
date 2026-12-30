// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// A method the program replaced is user code.
'use strict';

let calls = 0;
const util = {
  size: (s) => s.length,
};
const plain = util.size;
util.size = (s) => {
  calls++;
  return plain(s);
};
function conv(x) {
  return { v: util.size(x) };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}
console.log(run(['ab', 'ab', 'ab']));
console.log(calls);
