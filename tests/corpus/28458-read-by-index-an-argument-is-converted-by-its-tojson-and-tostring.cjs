// 28440 with its results read by an indexed loop, so that the loop is judged by what the callee and the body do.
// A loop whose elements repeat with a period: the shape where the result of i-P may be reused for i.
// The same object is passed each time; JSON.stringify and a template call back into it.
// Wrong shortcut caught: a builtin that converts an argument is taken as free of user code
'use strict';

let n = 0;
let m = 0;
const c = {
  toJSON() {
    return 'j' + n++;
  },
  toString() {
    return 't' + m++;
  },
};
function conv(x, c) {
  return { v: x + JSON.stringify(c) + `${c}` };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i], c); // call
  let t = '';
  for (let i = 0; i < out.length; i++) t += (i ? ',' : '') + out[i].v;
  return t;
}
console.log(run(['x', 'x', 'x']), n, m);
