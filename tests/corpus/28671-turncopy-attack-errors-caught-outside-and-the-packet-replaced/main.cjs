'use strict';
const Packet = require('./packet.cjs');
function rec(t, v) { return { t: t, value: v, byteLength: undefined, writer: Packet.prototype.writeInt8, isNull: v === null }; }
function hex(packet) { return packet.offset + ' ' + packet.buffer.toString('hex', 0, packet.offset); }
let current = null;
function ser(all, cap) {
  const packet = new Packet(Buffer.alloc(cap));
  current = packet;
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  return packet;
}

const a = rec(7, 1), bad = rec(300, null);
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
const out = [];
for (let r = 0; r < 6; r++) {
  all[50] = r === 3 ? bad : a;
  try { ser(all, r % 2 ? 400 : 75); } catch (err) { out.push(err.name); }
  out.push(hex(current));
  a.t = a.t + 1;
}
console.log(out.join('\n'));
