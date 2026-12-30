// The function handed back is a method read from the prototype of a class, one of two by the value given.
'use strict';

class Packet {
  constructor() {
    this.base = '>';
  }
  writeText(x) {
    return this.base + x;
  }
  writeTwice(x) {
    return this.base + x + x;
  }
}
function field(x) {
  let writer = Packet.prototype.writeText;
  if (x === 'b') writer = Packet.prototype.writeTwice;
  return { f: writer, v: x };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = field(src[i]); // call
  let s = '';
  const box = new Packet();
  for (let i = 0; i < out.length; i++) s += out[i].f.call(box, out[i].v) + ';';
  for (let i = 2; i < out.length; i++) s += (out[i].f === out[i - 2].f) + ';';
  return s;
}
console.log(run(['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b']));
