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
const P = Packet.prototype;
function of(writer, value, byteLength) { return { value, byteLength, writer, isNull: false }; }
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

let turn = 0;
let packet = new Packet(Buffer.alloc(120, 0x05));
const jumps = [3, 0, 2.5, -1, 116, 110, 7];
const moving = { writer: Packet.prototype.writeLengthCodedUtf8String, byteLength: 3, isNull: false,
  get value() { turn++; if (turn % 3 === 0) packet.offset = jumps[(turn / 3 | 0) % jumps.length]; if (turn % 4 === 1) packet.buffer.fill(turn, 0, 40); return 'abc'; } };
const all = [];
for (let i = 0; i < 60; i++) all.push(i % 2 ? moving : param('abc'));
console.log(guarded(all, packet), hex(packet));
