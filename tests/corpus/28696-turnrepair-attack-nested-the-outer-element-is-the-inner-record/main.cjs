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
const a = rec(7, 1);
const all = [];
for (let i = 0; i < 70; i++) all.push(a);
function run(outer, all) {
  const packet = new Packet(Buffer.alloc(900));
  for (let r = 0; r < outer.length; r++) {
    const o = outer[r];
    o.t = o.t + 1;
    packet.writeInt8(o.t + 0);
    for (let i = 0; i < all.length; i++) {
      const e = all[i];
      packet.writeInt8(e.t + 0);
      if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
    }
    o.value = o.value + 1;
  }
  return packet;
}
console.log(hex(run([a, a, a], all)));
