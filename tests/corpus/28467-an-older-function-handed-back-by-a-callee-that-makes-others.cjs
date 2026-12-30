// The callee makes a function for its own use on every call and hands back one that existed before.
'use strict';

function plain(x) {
  return '>' + x;
}
plain.kind = 'plain';
function field(x) {
  const own = () => x + '!';
  return { f: plain, v: own() };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = field(src[i]); // call
  let s = '';
  for (let i = 2; i < out.length; i++) s += (out[i].f === out[i - 2].f) + ',' + out[i].f.call(null, out[i].v) + ';';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b']));
