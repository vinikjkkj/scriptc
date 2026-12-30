// 28424 with its results read by an indexed loop, so that the loop is judged by what the callee and the body do.
// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// One object and another one alternate; converting either counts.
// Wrong shortcut caught: the same object again is converted again: its getter and toString run
'use strict';

let gets = 0;
let strings = 0;
const a = {
  get size() {
    return ++gets;
  },
  toString() {
    strings++;
    return 'a';
  },
};
const b = {
  size: 9,
  toString() {
    return 'b' + strings;
  },
};
function conv(x) {
  return { v: `${x}:${x.size}` };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let t = '';
  for (let i = 0; i < out.length; i++) t += (i ? ';' : '') + out[i].v;
  return t;
}
console.log(run([a, b, a, b, a]), gets, strings);
