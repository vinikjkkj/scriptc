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

function two(all, a, b) {
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    if (!p.isNull) p.writer.call(a, p.value, p.byteLength);
    if (!p.isNull) p.writer.call(b, p.value, p.byteLength);
  }
}
const all = cycle(['abc', 7, 'de', 200], 24);
const base = Buffer.alloc(240, 0xee);
const a = new Packet(base.subarray(0, 120));
const b = new Packet(base.subarray(3, 123));
two(all, a, b);
console.log(a.offset, b.offset, base.toString('hex'));
const c = new Packet(base.subarray(121, 240));
const d = new Packet(base.subarray(121 + 1, 240));
for (let k = 0; k < 2; k++) { c.offset = 0; d.offset = 0; ser(all.slice(0, 16), c); ser(all.slice(4, 20), d); two(all.slice(0, 8), c, d); }
console.log(c.offset, d.offset, base.toString('hex'));
