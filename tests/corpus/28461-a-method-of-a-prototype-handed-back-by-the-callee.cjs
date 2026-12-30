// The function handed back is a method read from a prototype.
'use strict';

function Packet() {
  this.base = '>';
}
Packet.prototype.write = function write(x) {
  return this.base + x;
};
function field(x) {
  return { f: Packet.prototype.write, v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = field(src[i]); // call
  let s = '';
  const box = new Packet();
  for (let i = 0; i < out.length; i++) s += out[i].f.call(box, out[i].v) + ';';
  for (let i = 2; i < out.length; i++) {
    s += (out[i].f === out[i - 2].f) + ',' + out[i].v + ';';
  }
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b']));
