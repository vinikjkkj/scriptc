// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// Two objects alternate and the loop writes each after the call that read it.
// Wrong shortcut caught: the same object with other content is another input
'use strict';

function conv(o) {
  return { v: o.n };
}
function run(src) {
  let s = '';
  for (let i = 0; i < src.length; i++) {
    const r = conv(src[i]); // call
    s += r.v + ';';
    src[i].n += 10;
  }
  return s;
}
const p = { n: 1 };
const q = { n: 2 };
console.log(run([p, q, p, q, p, q]));
