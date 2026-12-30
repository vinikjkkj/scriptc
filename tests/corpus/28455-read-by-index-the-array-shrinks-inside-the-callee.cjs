// 28435 with its results read by an indexed loop, so that the loop is judged by what the callee and the body do.
// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The third time it sees the same element the callee cuts the array.
// Wrong shortcut caught: a call that shortens the array has to happen
'use strict';

let seen = 0;
const src = ['a', 'a', 'a', 'a', 'a', 'a'];
function conv(x) {
  if (++seen === 3) src.length = 4;
  return { v: x + seen };
}
function run(list) {
  const out = new Array(list.length);
  for (let i = 0; i < list.length; i++) out[i] = conv(list[i]); // call
  let t = '';
  for (let i = 0; i < list.length; i++) t += (i ? ';' : '') + out[i].v;
  return t + ' ' + list.length;
}
console.log(run(src));
