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
let flag = false;
const a = rec(7, null);
function run(all) {
  const packet = new Packet(Buffer.alloc(900));
  let stop = false;
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    if (stop) { stop = false; a.t = a.t + 1; continue; }
    packet.writeInt8(e.t + 0);
    if (flag) { flag = false; stop = true; }
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  return packet;
}
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
for (const k of [20, 40, 41, 60]) { const o = rec(0, null); o.t = { valueOf: function () { o.t = 1; flag = true; return 1; } }; all[k] = o; }
console.log(hex(run(all)));
