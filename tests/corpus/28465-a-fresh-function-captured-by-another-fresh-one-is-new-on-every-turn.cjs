// The callee makes two functions at each call, one capturing the other.
'use strict';

function field(x) {
  const inner = () => x;
  const outer = () => inner();
  return { f: outer, v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = field(src[i]); // call
  let s = '';
  for (let i = 2; i < out.length; i++) {
    s += (out[i].f === out[i - 2].f) + ',' + out[i].v + ';';
  }
  for (let i = 0; i < out.length; i++) s += out[i].f.call(null) + ';';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b']));
