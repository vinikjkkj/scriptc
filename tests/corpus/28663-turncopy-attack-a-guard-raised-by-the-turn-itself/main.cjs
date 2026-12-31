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

function run(all, a) {
  let flag = false;
  const once = rec(0, null);
  once.t = { valueOf: function () { once.t = 1; a.t = 9; flag = true; return 1; } };
  all[20] = once;
  const packet = new Packet(Buffer.alloc(400));
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    if (flag) { flag = false; }
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  console.log(hex(packet));
}
const a = rec(7, null);
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
run(all, a);
