// The same object comes round with other content after the callee wrote it.
'use strict';

const p = { k: 'p', n: 1 };
const q = { k: 'q', n: 2 };
const z = { k: 'z', n: 0 };
function conv(o) {
  if (o.k === 'z') p.n = 10;
  return { v: o.k + o.n };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]); // call
  let s = '';
  for (let i = 0; i < out.length; i++) s += out[i] ? out[i].v + ';' : '-;';
  return s;
}
console.log(run([p, q, p, q, p, z, p, q, p, q]));
