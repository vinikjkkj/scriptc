// A function the callee calls through a variable is another one from one turn on.
'use strict';

function first(x) {
  return x + '1';
}
function second(x) {
  return x + '2';
}
let pick = first;
function conv(x) {
  if (x === 'z') pick = x.length > 0 ? second : first;
  return { v: pick(x) };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i] ? out[i].v + ';' : '-;';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'z', 'a', 'b', 'a', 'b']));
