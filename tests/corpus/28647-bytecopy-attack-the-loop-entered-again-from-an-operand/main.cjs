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

const inner = cycle(['zz', 9, 'zz', 9], 12);
let depth = 0;
let packet = new Packet(Buffer.alloc(600, 0x01));
const side = new Packet(Buffer.alloc(600, 0x02));
const again = { writer: Packet.prototype.writeInt8, byteLength: undefined, isNull: false,
  get value() {
    if (depth < 2) { depth++; ser(outer.slice(0, 6), packet); ser(inner, side); guarded(inner, packet); depth--; }
    return 65;
  } };
const outer = [];
for (let i = 0; i < 18; i++) outer.push(i % 6 === 5 ? again : inner[i % inner.length]);
ser(outer, packet);
console.log(hex(packet));
console.log(hex(side));
