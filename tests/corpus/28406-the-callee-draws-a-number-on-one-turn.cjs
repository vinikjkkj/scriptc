// Only one element makes the callee draw a number: that turn is not kept and drops the others.
'use strict';

function conv(x) {
  let t = 0;
  if (x === 'z') t = Math.random() < 2 ? 1 : 0;
  return { v: x + t };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i] ? out[i].v + ';' : '-;';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'z', 'a', 'b', 'a', 'b']));
