// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The period is broken twice and returns, with another length the second time.
// Wrong shortcut caught: each element is compared, not only the first period
'use strict';

function conv(x) {
  return { v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  return out.map((r) => r.v).join('');
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'c', 'a', 'b', 'a', 'b', 'c', 'a', 'b', 'c', 'a', 'a', 'b', 'c']));
