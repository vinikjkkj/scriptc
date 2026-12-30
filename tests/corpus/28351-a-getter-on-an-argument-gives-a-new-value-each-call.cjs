// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// A getter on an object argument: every call reads it again.
'use strict';

let reads = 0;
class Hint {
  get kind() {
    return ++reads;
  }
}
const hints = [new Hint()];
function conv(x, h) {
  return { v: x + ':' + h.kind };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i], hints[0]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}
console.log(run(['a', 'a', 'a']));
console.log(reads);
