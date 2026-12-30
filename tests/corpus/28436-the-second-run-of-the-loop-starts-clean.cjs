// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The same elements are walked twice and the captured unit changes between the two runs.
// Wrong shortcut caught: a result kept from an earlier run of the loop
'use strict';

let unit = 'x';
function conv(x) {
  return { v: x + unit };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  return out.map((r) => r.v).join('');
}
const first = run(['a', 'b', 'a', 'b']);
unit = 'y';
console.log(first, run(['a', 'b', 'a', 'b']));
