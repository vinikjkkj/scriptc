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
const a = rec(7, 1), b = rec(8, null);
function run(groups) {
  const packet = new Packet(Buffer.alloc(900));
  for (let r = 0; r < groups.length; r++) {
    const all = groups[r];
    for (let i = 0; i < all.length; i++) {
      const e = all[i];
      packet.writeInt8(e.t + 0);
      if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
    }
    a.t = a.t + 1;
    a.value = a.value + 1;
  }
  return packet;
}
const groups = [];
for (let r = 0; r < 3; r++) { const g = []; for (let i = 0; i < 70; i++) g.push((i + r) % 2 ? a : b); groups.push(g); }
console.log(hex(run(groups)));
