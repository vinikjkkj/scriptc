// A function the callee calls through a variable is another one from one turn on.
'use strict';

let pick = null;
function conv(x) {
  if (pick === null) pick = (y) => y + '1';
  if (x === 'z') pick = (y) => y + '2';
  return { v: pick(x) };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i].v + ';';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'z', 'a', 'b', 'a', 'b']));
