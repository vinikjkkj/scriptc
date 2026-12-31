'use strict';
const Packet = require('./packet.cjs');
function param(v) {
  let writer = Packet.prototype.writeInt8;
  let byteLength;
  if (typeof v === 'string') { byteLength = Buffer.byteLength(v, 'utf8'); writer = Packet.prototype.writeLengthCodedUtf8String; }
  else if (typeof v === 'bigint') { writer = Packet.prototype.writeBig; }
  else if (typeof v === 'boolean') { v = v | 0; }
  return { value: v, byteLength, writer, isNull: v === null };
}
function of(writer, value, byteLength) { return { value, byteLength, writer: Packet.prototype[writer], isNull: false }; }
function ser(all, packet) {
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    if (!p.isNull) p.writer.call(packet, p.value, p.byteLength);
  }
}
function guarded(all, packet) {
  let errs = '';
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    try {
      if (!p.isNull) p.writer.call(packet, p.value, p.byteLength);
    } catch (e) { errs += i + ':' + e.name + ';'; }
  }
  return errs;
}
function cycle(kinds, n) { const all = []; for (let i = 0; i < n; i++) all.push(param(kinds[i % kinds.length])); return all; }
function hex(packet) { return packet.offset + ' ' + packet.buffer.toString('hex'); }

const floor = Math.floor, byteLength = Buffer.byteLength;
let turn = 0;
const moving = { writer: Packet.prototype.writeScaled, byteLength: undefined, isNull: false,
  get value() { turn++; if (turn === 6) Math.floor = () => 9; if (turn === 12) Math.floor = floor; return 3.7; } };
const all = [];
for (let i = 0; i < 36; i++) all.push(i % 2 ? of('writeScaled', 3.7) : moving);
let packet = new Packet(Buffer.alloc(80, 0x77));
ser(all, packet);
console.log(hex(packet));
let t2 = 0;
const measured = { writer: Packet.prototype.writeLengthCodedUtf8String, byteLength: undefined, isNull: false,
  get value() { t2++; if (t2 === 6) Buffer.byteLength = () => 2; if (t2 === 12) Buffer.byteLength = byteLength; return 'abcd'; } };
const plain = { writer: Packet.prototype.writeLengthCodedUtf8String, byteLength: undefined, isNull: false, value: 'abcd' };
const list = [];
for (let i = 0; i < 36; i++) list.push(i % 2 ? plain : measured);
packet = new Packet(Buffer.alloc(200, 0x77));
ser(list, packet);
console.log(hex(packet));
