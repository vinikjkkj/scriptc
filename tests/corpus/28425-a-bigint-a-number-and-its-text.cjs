// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// Elements equal as text and different in kind, with period one and two.
// Wrong shortcut caught: 1n, 1 and '1' print alike and are three kinds
'use strict';

function conv(x) {
  return { v: typeof x + ':' + x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  return out.map((r) => r.v).join(';');
}
console.log(run([1, 1n, '1', 1n, 1, 1, 1n, 1n, true, 'true']));
