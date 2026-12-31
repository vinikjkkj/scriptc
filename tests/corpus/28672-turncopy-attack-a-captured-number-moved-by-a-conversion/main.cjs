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

let k = 1;
function add(v) { this.writeInt8(v + k); }
const a = rec(7, 3);
a.writer = add;
const once = rec(0, null);
once.t = { valueOf: function () { once.t = 1; k = 5; return 1; } };
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
all[20] = once;
console.log(hex(ser(all, 400)));
