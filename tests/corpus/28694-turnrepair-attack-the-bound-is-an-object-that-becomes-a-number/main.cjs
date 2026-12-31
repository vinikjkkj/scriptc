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
const a = rec(7, null);
let c = 0;
function run(all, n) {
  const packet = new Packet(Buffer.alloc(900));
  for (let i = 0; i < n; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
    if (flip) { flip = false; }
  }
  return packet;
}
let flip = false;
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
const bound = { valueOf: function () { c = c + 1; if (c === 30) a.t = 9; return 80; } };
const lengths = [bound, 80];
console.log(hex(run(all, lengths[0])), c);
console.log(hex(run(all, lengths[1])), c);
