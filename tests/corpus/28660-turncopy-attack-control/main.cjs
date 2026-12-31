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

const a = rec(7, 1), b = rec(8, null), c = rec(9, 2);
const all = [];
for (let i = 0; i < 90; i++) all.push([a, b, c][i % 3]);
const packet = new Packet(Buffer.alloc(400));
ser(all, packet);
console.log(hex(packet));
