// The function is called as a method of the result, so it may write the result: equal calls must still give records of their own.
'use strict';

function bump() {
  this.count = this.count + 1;
  return this.count;
}
function conv(x) {
  return { value: x, count: 0, bump };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].value + ' ' + out[i].bump());
  console.log(seen.join('\n'));
}
run([1, 1, 1, 2, 2]);
