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

function rounds(all) {
  let t = '';
  for (let r = 0; r < 8; r++) {
    const d = new Packet(Buffer.alloc(r % 2 ? 100 : 37, r));
    for (let i = 0; i < all.length; i++) {
      const p = all[i];
      try {
        if (!p.isNull) p.writer.call(d, p.value, p.byteLength);
      } catch (e) { t += 'x'; }
    }
    t += d.offset + ' ' + d.buffer.toString('hex') + '\n';
    all[r] = param('r' + r);
    all[r + 8] = of(P.writeInt16, r);
  }
  return t;
}
console.log(rounds(cycle(['abc', 7, 'long'.repeat(30), 'abc', 7], 25)));
