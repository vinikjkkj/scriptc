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
let k = 0;
const a = rec(7, 3);
a.writer = function (v) { this.writeInt8(v + k); k = (k + 1) % 50; };
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
function run(all, packet) {
  for (let r = 0; r < 2; r++) {
    for (let i = 0; i < all.length; i++) {
      const e = all[i];
      if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
    }
  }
}
const packet = new Packet(Buffer.alloc(400));
run(all, packet);
console.log(hex(packet));
