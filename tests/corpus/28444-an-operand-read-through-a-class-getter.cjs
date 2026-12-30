// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The second argument is read through a getter that counts.
// Wrong shortcut caught: an operand read from an object is taken as loop invariant
'use strict';

let n = 0;
class Counter {
  get k() {
    return n++;
  }
}
const all = [new Counter()];
function conv(x, k) {
  return { v: x + k };
}
function run(src) {
  const o = all[0];
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i], o.k); // call
  return out.map((r) => r.v).join(',');
}
console.log(run(['x', 'x', 'x']), n);
