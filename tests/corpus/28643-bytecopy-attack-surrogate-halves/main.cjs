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

const hi = String.fromCharCode(0xd83d), lo = String.fromCharCode(0xde00);
const made = [hi + lo, hi, lo, lo + hi, 'a' + hi + lo + 'b', hi + 'a' + lo, '\ufffd', hi + lo, ''];
const all = [];
for (let i = 0; i < 45; i++) all.push(param(made[i % made.length]));
const bare = [];
for (let i = 0; i < 45; i++) bare.push({ value: made[i % made.length], byteLength: undefined, writer: Packet.prototype.writeLengthCodedUtf8String, isNull: false });
const wide = [];
for (let i = 0; i < 45; i++) { const s = made[i % made.length]; wide.push(of(P.writeLengthCodedUtf8String, s, s.length)); }
for (let k = 0; k < 3; k++) {
  for (const list of [all, bare, wide]) {
    const packet = new Packet(Buffer.alloc(400, 0x50 + k));
    ser(list, packet);
    console.log(hex(packet));
  }
}
console.log(made.map((s) => Buffer.byteLength(s, 'utf8')).join());
