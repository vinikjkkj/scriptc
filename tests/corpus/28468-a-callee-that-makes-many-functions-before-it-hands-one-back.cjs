// The callee makes more functions than the reuse follows, then hands back one of the latest or an older one.
'use strict';

function plain(x) {
  return '>' + x;
}
plain.kind = 'plain';
function field(x) {
  let last = null;
  for (let j = 0; j < 100; j++) last = () => x + j;
  return { f: x === 'a' ? plain : last, v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = field(src[i]); // call
  let s = '';
  for (let i = 2; i < out.length; i++) s += (out[i].f === out[i - 2].f) + ',' + out[i].f.call(null, out[i].v) + ';';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b']));
