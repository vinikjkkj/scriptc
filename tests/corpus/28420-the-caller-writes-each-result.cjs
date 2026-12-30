// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// After the loop the caller counts in every result and renames the first.
// Wrong shortcut caught: one object handed out twice keeps the caller's writes
'use strict';

function conv(x) {
  return { v: x, n: 0 };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let total = 0;
  for (let i = 0; i < out.length; i++) {
    out[i].n++;
    total += out[i].n;
  }
  out[0].v = 'z';
  return total + ' ' + out.map((r) => r.v + r.n).join(',');
}
console.log(run(['a', 'b', 'a', 'b', 'a']));
