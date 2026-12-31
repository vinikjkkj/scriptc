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

const ab = new ArrayBuffer(96, { maxByteLength: 256 });
let packet = new Packet(Buffer.from(ab));
let turn = 0;
const moving = { writer: Packet.prototype.writeInt32, byteLength: undefined, isNull: false,
  get value() { turn++; if (turn === 6) ab.resize(30); if (turn === 12) ab.resize(200); return 7; } };
const all = [];
for (let i = 0; i < 40; i++) all.push(i % 2 ? moving : param('abc'));
console.log(guarded(all, packet), packet.offset, ab.byteLength, Buffer.from(ab).toString('hex'));
const gone = new ArrayBuffer(128);
let kept;
packet = new Packet(Buffer.from(gone));
let t2 = 0;
const taking = { writer: Packet.prototype.writeInt32, byteLength: undefined, isNull: false,
  get value() { t2++; if (t2 === 6) kept = gone.transfer(); return 7; } };
const more = [];
for (let i = 0; i < 24; i++) more.push(i % 2 ? taking : param('abc'));
console.log(guarded(more, packet), packet.offset, gone.byteLength, Buffer.from(kept).toString('hex'));
