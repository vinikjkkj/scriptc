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
let which = 0;
function run(all) {
  let packet = new Packet(Buffer.alloc(900));
  const first = packet, second = new Packet(Buffer.alloc(900, 170));
  let back = false, move = false, away = false;
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    if (move) { move = false; packet.offset = 2; }
    if (away) { away = false; packet = second; }
    if (back) { back = false; packet = first; }
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
    if (which === 1) { which = 0; move = true; }
    if (which === 2) { which = 0; away = true; }
    if (which === 3) { which = 0; back = true; }
  }
  console.log(hex(second));
  return first;
}
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
for (const [k, w] of [[20, 1], [40, 2], [60, 3]]) { const o = rec(0, null); o.t = { valueOf: function () { o.t = 1; which = w; return 1; } }; all[k] = o; }
console.log(hex(run(all)));
