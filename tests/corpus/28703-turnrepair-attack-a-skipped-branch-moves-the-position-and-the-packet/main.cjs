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
function run(all) {
  let packet = new Packet(Buffer.alloc(900));
  const first = packet, second = new Packet(Buffer.alloc(900, 170));
  let back = false, move = false, away = false;
  const at20 = rec(0, null), at40 = rec(0, null), at60 = rec(0, null);
  at20.t = { valueOf: function () { at20.t = 1; move = true; return 1; } };
  at40.t = { valueOf: function () { at40.t = 1; away = true; return 1; } };
  at60.t = { valueOf: function () { at60.t = 1; back = true; return 1; } };
  all[20] = at20; all[40] = at40; all[60] = at60;
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    if (move) { move = false; packet.offset = 2; }
    if (away) { away = false; packet = second; }
    if (back) { back = false; packet = first; }
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
  console.log(hex(second));
  return first;
}
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
console.log(hex(run(all)));
