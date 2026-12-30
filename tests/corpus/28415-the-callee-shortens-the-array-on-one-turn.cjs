// The call that cuts the array happens, and the loop ends where the array now does.
'use strict';

const list = ['a', 'b', 'a', 'b', 'a', 'z', 'a', 'b', 'a', 'b'];
function conv(x) {
  if (x === 'z') list.length = 8;
  return { v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i] ? out[i].v + ';' : '-;';
  return s;
}
console.log(run(list), list.length);
