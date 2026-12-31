'use strict';
const Packet = require('./packet.cjs');
function rec(t, v) { return { t: t, value: v, byteLength: undefined, writer: Packet.prototype.writeInt8, isNull: v === null }; }
function hex(packet) { return packet.offset + ' ' + packet.buffer.toString('hex', 0, packet.offset); }
function ser(all, packet) {
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
}

const a = rec(7, 1), b = rec(8, null);
const all = [];
for (let i = 0; i < 80; i++) all.push(i % 2 ? a : b);
const out = [];
for (let r = 0; r < 4; r++) {
  const packet = new Packet(Buffer.alloc(400));
  ser(all, packet);
  out.push(hex(packet));
  if (r < 2) { a.t = a.t + 1; a.value = a.value + 1; }
  if (r === 1) Object.freeze(a);
  if (r === 1) b.extra = 1;
}
console.log(out.join('\n'));
