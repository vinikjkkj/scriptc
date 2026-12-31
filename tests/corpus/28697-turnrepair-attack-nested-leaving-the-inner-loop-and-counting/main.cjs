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
b.writer = counting;
function run(all) {
  const packet = new Packet(Buffer.alloc(900));
  for (let r = 0; r < 4; r++) {
    let stop = false, skip = false;
    for (let i = 0; i < all.length; i++) {
      const e = all[i];
      if (stop) break;
      if (skip) { skip = false; continue; }
      packet.writeInt8(e.t + 0);
      if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
    }
  }
  return packet;
}
const all = [];
for (let i = 0; i < 90; i++) all.push(i % 9 === 8 ? b : a);
console.log(hex(run(all)), n);
