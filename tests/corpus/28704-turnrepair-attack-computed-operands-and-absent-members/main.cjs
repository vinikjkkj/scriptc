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
const a = { t: '7', writer: Packet.prototype.writeInt8, isNull: false, value: 3 }, b = { t: 8, writer: Packet.prototype.writeInt16, value: null };
function run(all) {
  const packet = new Packet(Buffer.alloc(900));
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    packet.writeInt8(+e.t);
    packet.writeInt8(e.extra ? 1 : 2);
    if (e.value !== null && !e.isNull) e.writer.call(packet, e.value, e.byteLength);
    else packet.writeInt8(e.missing === undefined ? 5 : 6);
  }
  return packet;
}
const all = [];
for (let i = 0; i < 80; i++) all.push(i % 3 === 2 ? b : a);
console.log(hex(run(all)));
