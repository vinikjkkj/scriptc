// A loop that keeps each call's result in a fresh array it only reads: the shape where an earlier result may be reused.
// A patched String.prototype.toString is an effect of every call.
'use strict';

let calls = 0;
const plain = String.prototype.toString;
String.prototype.toString = function () {
  calls++;
  return plain.call(this);
};
function conv(x) {
  return { v: x.toString() };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].v);
  return seen.join(',');
}
console.log(run(['', '', 'a', 'a']));
console.log(calls);
