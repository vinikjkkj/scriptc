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

const values = [0, -0, NaN, 1, 1.5, Infinity, -Infinity, 0.1 + 0.2, 0.3, 4294967296.5];
const all = [];
for (let i = 0; i < 80; i++) all.push(of(i % 2 ? Packet.prototype.writeDouble : Packet.prototype.writeFloat, values[(i >> 1) % 5 + (i < 40 ? 0 : 5)]));
const zeros = [];
for (let i = 0; i < 48; i++) zeros.push(of(Packet.prototype.writeDouble, [0, -0, 0, -0, NaN, -NaN][i % 6]));
const kinds = [];
const k = [1, '1', true, 1n, 0, '0', false, 0n, -1n, '', null, undefined];
for (let i = 0; i < 72; i++) kinds.push(param(k[i % k.length]));
for (const list of [all, zeros, kinds]) {
  const packet = new Packet(Buffer.alloc(700, 0x66));
  console.log(guarded(list, packet), hex(packet));
}
