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
  return out.map((r) => r.v).join(';') + ' ' + list.length;
}
console.log(run(src));
