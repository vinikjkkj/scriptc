'use strict';
const Packet = require('./packet.cjs');
function rec(t, v) { return { t: t, value: v, byteLength: undefined, writer: Packet.prototype.writeInt8, isNull: v === null }; }
function hex(packet) { return packet.offset + ' ' + packet.buffer.toString('hex', 0, packet.offset); }
function ser(all, packet) {
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    packet.writeInt8(e.t + 0);
    if (!e.isNull) e.writer.call(packet, e.value, e.byteLength);
  }
}

const r = [];
for (let k = 0; k < 12; k++) r.push(rec(k + 1, k % 2 ? k : null));
const all = [];
const periods = [3, 5, 3, 8, 1, 9, 2];
for (let p = 0; p < periods.length; p++) for (let i = 0; i < 40; i++) all.push(r[i % periods[p]]);
const packet = new Packet(Buffer.alloc(900));
ser(all, packet);
console.log(hex(packet));
