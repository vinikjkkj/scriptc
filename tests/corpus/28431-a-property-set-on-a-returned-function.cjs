// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// After the loop one of the functions is marked and all are read.
// Wrong shortcut caught: a function result is an object too
'use strict';

function conv(x) {
  return () => x;
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  out[0].mark = '+';
  return out.map((f) => f() + (f.mark ?? '-')).join(';');
}
console.log(run(['f', 'f', 'f']));
