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
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
all[20] = all;
all.t = 4; all.isNull = true;
all[30] = [1];
all[30].t = 5; all[30].isNull = true;
const other = new Packet(Buffer.alloc(8));
all[40] = other;
other.t = 6;
other.isNull = true;
console.log(hex(ser(all, 400)));
