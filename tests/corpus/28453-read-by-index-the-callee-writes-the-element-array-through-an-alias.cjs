// 28427 with its results read by an indexed loop, so that the loop is judged by what the callee and the body do.
// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The callee rewrites a later element of the very array the loop walks.
// Wrong shortcut caught: once a period was seen, the elements are still read
'use strict';

const src = ['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b'];
const alias = src;
function conv(x) {
  if (x === 'b') alias[6] = 'q';
  return { v: x };
}
function run(list) {
  const out = new Array(list.length);
  for (let i = 0; i < list.length; i++) out[i] = conv(list[i]); // call
  let t = '';
  for (let i = 0; i < out.length; i++) t += out[i].v;
  return t;
}
console.log(run(src));
