// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The callee refuses after its third call; the elements repeat every two.
// Wrong shortcut caught: a call that would have thrown is not replaced by an earlier value
'use strict';

let left = 3;
function conv(x) {
  if (left-- <= 0) throw new Error('spent at ' + x);
  return { v: x };
}
function run(src) {
  let s = '';
  for (let i = 0; i < src.length; i++) {
    try {
      const r = conv(src[i]); // call
      s += r.v;
    } catch (e) {
      s += '[' + e.message + ']';
    }
  }
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'b']), left);
