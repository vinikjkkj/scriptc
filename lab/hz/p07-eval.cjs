'use strict';
class Packet {
  constructor(buffer, start) {
    this.buffer = buffer;
    this.offset = start;
  }
  readInt8() {
    return this.buffer[this.offset++];
  }
  readInt16() {
    this.offset += 2;
    return this.buffer.readUInt16LE(this.offset - 2);
  }
}
const data = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
const box = [new Packet(data, 0)];
function read(p) {
  const a = p.readInt8();
  const b = p.readInt16();
  return String(a) + ' ' + String(b) + ' ' + String(p.offset);
}
function step(name, fn) {
  try {
    console.log(name, 'ok', String(fn()));
  } catch (e) {
    console.log(name, 'threw', e.constructor.name, e.message);
  }
}
step('plain', () => read(box[0]));
step('write', () => { const src = ['P.prototype.readInt8 = function () ', '{ return 99; }'].join(data[0] ? '' : ' '); new Function('P', src)(Packet); return 'written'; });
step('after', () => read(box[0]));
