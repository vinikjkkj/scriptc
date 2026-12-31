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
const a = rec(7, null);
const g = { writer: Packet.prototype.writeInt8, isNull: true };
Object.defineProperty(g, 't', { get: function () { n = n + 1; if (n === 3) a.t = 9; return 3; }, enumerable: true });
function run(all) {
  const packet = new Packet(Buffer.alloc(900));
  
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
    
  }
  return packet;
}
const all = [];
for (let i = 0; i < 80; i++) all.push(i % 8 === 7 ? g : a);
console.log(hex(run(all)), n);
