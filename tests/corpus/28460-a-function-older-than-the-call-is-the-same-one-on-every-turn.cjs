// The callee hands back one of two functions that carry properties: the very same object on every turn, as under Node.
'use strict';

function plain(x) {
  return this.base + x;
}
plain.kind = 'plain';
function doubled(x) {
  return this.base + x + x;
}
doubled.kind = 'doubled';
function field(x) {
  return { f: x === 'a' ? plain : doubled, v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = field(src[i]); // call
  let s = '';
  const box = { base: '>' };
  for (let i = 0; i < out.length; i++) s += out[i].f.call(box, out[i].v) + ';';
  for (let i = 2; i < out.length; i++) {
    s += (out[i].f === out[i - 2].f) + ',' + out[i].v + ';';
  }
  s += out[0].f.kind + out[1].f.kind;
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b']));
