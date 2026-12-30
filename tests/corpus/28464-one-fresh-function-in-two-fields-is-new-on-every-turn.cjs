// The callee makes one function at each call and puts it in two fields.
'use strict';

function field(x) {
  const made = () => x;
  return { f: made, g: made, v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = field(src[i]); // call
  let s = '';
  for (let i = 2; i < out.length; i++) {
    s += (out[i].f === out[i - 2].f) + ',' + out[i].v + ';';
  }
  for (let i = 0; i < out.length; i++) s += (out[i].f === out[i].g) + out[i].g.call(null) + ';';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b']));
