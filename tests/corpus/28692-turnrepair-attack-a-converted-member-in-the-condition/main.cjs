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
let c = 0;
const a = rec(7, null);
const b = { t: 3, writer: Packet.prototype.writeInt8, value: 1, flag: { valueOf: function () { c = c + 1; if (c === 5) a.t = 9; return 0; } } };
a.flag = 0;
function run(all) {
  const packet = new Packet(Buffer.alloc(900));
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (e.flag > 0) e.writer.call(packet, e.value, e.byteLength);
  }
  return packet;
}
const all = [];
for (let i = 0; i < 80; i++) all.push(i % 8 === 7 ? b : a);
console.log(hex(run(all)), c);
