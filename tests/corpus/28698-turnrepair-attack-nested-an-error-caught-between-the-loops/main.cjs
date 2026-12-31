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
function run(all) {
  const packet = new Packet(Buffer.alloc(900));
  let caught = 0;
  for (let r = 0; r < 4; r++) {
    all[50] = r % 2 ? bad : a;
    try {
      for (let i = 0; i < all.length; i++) {
        const e = all[i];
        packet.writeInt8(e.t + 0);
        if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
      }
    } catch (err) {
      caught = caught + 1;
      a.t = a.t + 1;
    }
  }
  console.log(caught);
  return packet;
}
const all = [];
for (let i = 0; i < 70; i++) all.push(a);
console.log(hex(run(all)));
