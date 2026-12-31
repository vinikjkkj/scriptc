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
let n = 0;
function counting(v) { this.writeInt8(v); n = n + 1; }
const a = rec(7, 1), b = rec(8, 2);
function run(all) {
  const packet = new Packet(Buffer.alloc(900));
  for (let r = 0; r < 2; r++) {
    for (let i = 0; i < all.length; i++) {
      const e = all[i];
      packet.writeInt8(e.t + 0);
      if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
    }
    b.writer = counting;
    a.t = a.t + 1;
    for (let j = 0; j < all.length; j++) {
      const f = all[j];
      packet.writeInt8(f.t + 0);
      if (!f.isNull) f.writer.call(packet, f.value, f.byteLength);
    }
    b.writer = Packet.prototype.writeInt8;
  }
  return packet;
}
const all = [];
for (let i = 0; i < 70; i++) all.push(i % 2 ? a : b);
console.log(hex(run(all)), n);
