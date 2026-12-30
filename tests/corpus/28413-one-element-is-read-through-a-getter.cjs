// One element is read through a getter that moves what the other calls read.
'use strict';

let n = 0;
const counted = {};
Object.defineProperty(counted, 'k', {
  get() {
    n++;
    return 'c';
  },
  enumerable: true,
});
const p = { k: 'p' };
const q = { k: 'q' };
function conv(o) {
  return { v: o.k + n };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i].v + ';';
  return s;
}
console.log(run([p, q, p, q, p, counted, p, q, p, q]), n);
