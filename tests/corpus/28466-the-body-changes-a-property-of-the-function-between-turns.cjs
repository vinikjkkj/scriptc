// The loop body changes a property of the function the callee hands back, and the callee reads it.
'use strict';

function writer(x) {
  return x;
}
writer.width = 0;
function field(x) {
  return { f: writer, v: x + writer.width };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) {
    writer.width = i >> 2;
    out[i] = field(src[i]); // call
  }
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i].v + out[i].f.width + ';';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b']));
