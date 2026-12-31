'use strict';
const Packet = require('./packet.cjs');
function param(v) {
  let writer = Packet.prototype.writeInt8;
  let byteLength;
  if (typeof v === 'string') { byteLength = Buffer.byteLength(v, 'utf8'); writer = Packet.prototype.writeLengthCodedUtf8String; }
  else if (typeof v === 'bigint') { writer = Packet.prototype.writeBig; }
  else if (typeof v === 'boolean') { v = v | 0; }
  return { value: v, byteLength, writer, isNull: v === null };
}
const P = Packet.prototype;
function of(writer, value, byteLength) { return { value, byteLength, writer, isNull: false }; }
function ser(all, packet) {
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    if (!p.isNull) p.writer.call(packet, p.value, p.byteLength);
  }
}
function guarded(all, packet) {
  let errs = '';
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    try {
      if (!p.isNull) p.writer.call(packet, p.value, p.byteLength);
    } catch (e) { errs += i + ':' + e.name + ';'; }
  }
  return errs;
}
function cycle(kinds, n) { const all = []; for (let i = 0; i < n; i++) all.push(param(kinds[i % kinds.length])); return all; }
function hex(packet) { return packet.offset + ' ' + packet.buffer.toString('hex'); }

function* drive(all) {
  const packet = new Packet(Buffer.alloc(120, 0x04));
  for (let k = 0; k < 5; k++) {
    packet.offset = k;
    ser(all, packet);
    yield hex(packet);
    packet.buffer.fill(0x40 + k);
    all[k] = param(k + 1);
  }
}
const one = drive(cycle(['abc', 7, 'abc', 7], 20));
const two = drive(cycle(['abd', 8, 'abd', 8], 20));
for (let k = 0; k < 5; k++) { console.log(one.next().value); console.log(two.next().value); }
