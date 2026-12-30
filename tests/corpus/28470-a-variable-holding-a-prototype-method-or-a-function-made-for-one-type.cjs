// A callee that picks a method of a class prototype into a variable which for one type holds a function made there instead.
'use strict';

class Packet {
  constructor() {
    this.base = '>';
  }
  writeBuffer(x) {
    return this.base + x;
  }
  writeText(x) {
    return this.base + x + '.';
  }
  writeNumber(x) {
    return this.base + x + '#';
  }
}
function toParameter(value, zone) {
  let writer = Packet.prototype.writeBuffer;
  switch (typeof value) {
    case 'number':
      writer = Packet.prototype.writeNumber;
      break;
    case 'boolean':
      writer = function (v) {
        return this.base + v + zone;
      };
      break;
    default:
      writer = Packet.prototype.writeText;
  }
  return { value: value, writer: writer };
}
function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = toParameter(src[i], 'z'); // call
  let s = '';
  const box = new Packet();
  for (let i = 0; i < out.length; i++) s += out[i].writer.call(box, out[i].value) + ';';
  return s;
}
console.log(run(['a', 1, 'a', 1, 'a', 1, 'a', 1]));
