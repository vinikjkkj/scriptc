// The function of a result is only called with a receiver that is not the result: the loop may hand one record out again.
'use strict';

function add(value) {
  this.total += value;
  return this.total;
}
function conv(x) {
  return { value: x, add };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const sink = { total: 0 };
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].add.call(sink, out[i].value));
  console.log(seen.join(' '));
}
run([1, 1, 1, 2, 2]);
