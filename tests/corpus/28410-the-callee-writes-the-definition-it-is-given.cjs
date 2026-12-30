// The definition passed beside each element is written by the callee on one turn.
'use strict';

const def = { type: 3 };
function conv(x, d) {
  if (x === 'z') def.type = 8;
  return { v: x + d.type };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i], def); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i] ? out[i].v + ';' : '-;';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'z', 'a', 'b', 'a', 'b']));
