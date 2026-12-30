// Values that print alike are different keys, and each comes round again.
'use strict';

function conv(x) {
  return { v: typeof x + ':' + x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i] ? out[i].v + ';' : '-;';
  return s;
}
console.log(run([1, 1n, '1', true, 'true', 1, 1n, '1', true, 'true']));
