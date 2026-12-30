// One element is an object whose conversion moves what the other calls read.
'use strict';

let n = 0;
const o = {
  toString() {
    n++;
    return 'o';
  },
};
function conv(x) {
  return { v: `${x}` + n };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i] ? out[i].v + ';' : '-;';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', o, 'a', 'b', 'a', 'b']), n);
