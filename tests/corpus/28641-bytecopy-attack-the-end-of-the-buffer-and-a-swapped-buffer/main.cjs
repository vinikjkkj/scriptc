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

const all = cycle(['abcdef', 65, 'xy', 'abcdef', 65], 30);
for (let n = 40; n < 72; n++) {
  const packet = new Packet(Buffer.alloc(n, 0x11));
  console.log(n, guarded(all, packet).slice(0, 60), hex(packet));
}
const small = Buffer.alloc(33, 0x22), other = Buffer.alloc(90, 0x33);
let packet = new Packet(small);
let turn = 0;
const moving = { writer: Packet.prototype.writeLengthCodedUtf8String, byteLength: 6, isNull: false,
  get value() { turn++; if (turn === 4) packet.buffer = other; if (turn === 7) packet.buffer = small.subarray(0, 20); if (turn === 9) packet.buffer = other.subarray(10); return 'abcdef'; } };
const mixed = [];
for (let i = 0; i < 16; i++) mixed.push(i % 2 ? moving : param(65));
console.log(guarded(mixed, packet), packet.offset, small.toString('hex'), other.toString('hex'));
