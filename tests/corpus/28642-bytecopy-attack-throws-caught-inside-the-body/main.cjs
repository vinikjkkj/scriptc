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

const good = cycle(['abc', 7, 'abc', 7], 12);
const bad = [of(Packet.prototype.writeInt8, 300), of(Packet.prototype.writeSigned, 200), of(Packet.prototype.writeInt8, -1), of(Packet.prototype.writeInt32, 4294967296), of(Packet.prototype.writeBig, 1), of(Packet.prototype.writeInt16, 70000)];
const all = [];
for (let i = 0; i < 36; i++) all.push(i % 3 === 2 ? bad[(i / 3 | 0) % bad.length] : good[i % good.length]);
for (const n of [200, 61, 47, 9]) {
  const packet = new Packet(Buffer.alloc(n, 0x44));
  console.log(guarded(all, packet), hex(packet));
  packet.offset = 0;
  console.log(guarded(all, packet), hex(packet));
}
