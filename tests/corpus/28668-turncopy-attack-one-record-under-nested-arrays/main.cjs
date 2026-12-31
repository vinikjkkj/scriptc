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

function run(groups, packet) {
  for (let g = 0; g < groups.length; g++) {
    const all = groups[g];
    packet.writeInt8(all.t + 0);
    for (let i = 0; i < all.items.length; i++) {
      const e = all.items[i];
      packet.writeInt8(e.t + 0);
      if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
    }
    all.items[0].t = all.items[0].t + 1;
  }
}
const a = rec(7, null), b = rec(8, 5);
const one = [], two = [];
for (let i = 0; i < 70; i++) { one.push(a); two.push(i % 2 ? a : b); }
const packet = new Packet(Buffer.alloc(900));
run([{ t: 1, items: one }, { t: 2, items: two }, { t: 3, items: one }], packet);
console.log(hex(packet));
