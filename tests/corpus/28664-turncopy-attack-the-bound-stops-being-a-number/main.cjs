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

function run(all, a, total) {
  let n = total;
  const first = rec(0, null), second = rec(0, null);
  first.t = { valueOf: function () { first.t = 1; a.t = 9; n = '80'; return 1; } };
  second.t = { valueOf: function () { second.t = 1; n = 80; return 1; } };
  all[20] = first;
  all[30] = second;
  const packet = new Packet(Buffer.alloc(400));
  for (let i = 0; i < n; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  console.log(hex(packet));
}
const a = rec(7, null);
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
const lengths = [80, 'x'];
run(all, a, lengths[0]);
