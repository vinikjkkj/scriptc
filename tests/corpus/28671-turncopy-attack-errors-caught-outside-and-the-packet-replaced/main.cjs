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

const a = rec(7, 1), bad = rec(300, null);
const all = [];
for (let i = 0; i < 80; i++) all.push(a);
const out = [];
for (let r = 0; r < 6; r++) {
  let packet = new Packet(Buffer.alloc(r % 2 ? 400 : 75));
  all[50] = r === 3 ? bad : a;
  try { ser(all, packet); } catch (err) { out.push(err.name); }
  out.push(hex(packet));
  a.t = a.t + 1;
}
console.log(out.join('\n'));
