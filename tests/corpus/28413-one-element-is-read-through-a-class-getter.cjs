// One element is read through a getter that moves what the other calls read.
'use strict';

let n = 0;
class Counted {
  get k() {
    n++;
    return 'c';
  }
}
const p = { k: 'p' };
const q = { k: 'q' };
function conv(o) {
  return { v: o.k + n };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i] ? out[i].v + ';' : '-;';
  return s;
}
console.log(run([p, q, p, q, p, new Counted(), p, q, p, q]), n);
