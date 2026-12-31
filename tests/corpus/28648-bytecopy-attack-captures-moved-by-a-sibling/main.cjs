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

function cell() {
  let bias = 1, flip = false, word = 'aa', a = 1, b = 2, c = 3;
  return {
    add(v) { this.writeInt8(v + bias); },
    pick(v) { if (flip) { this.writeInt8(v); } else { this.writeInt16(v); } },
    say(v) { this.writeLengthCodedUtf8String(word, v); },
    sum(v) { this.writeInt8(v + a + b + c); },
    move() { bias += 1; flip = !flip; word = word === 'aa' ? 'bb' : 'aa'; c += 10; },
  };
}
const x = cell(), y = cell();
y.move.call(null);
let turn = 0;
const mover = { writer: Packet.prototype.writeInt8, byteLength: undefined, isNull: false, get value() { turn++; if (turn % 2 === 0) x.move.call(null); return 0; } };
const mk = (writer, value) => ({ writer, value, byteLength: undefined, isNull: false });
const list = [mk(x.add, 3), mk(x.pick, 4), mk(x.say, 2), mk(x.sum, 5), mk(y.add, 3), mk(y.pick, 4), mk(y.say, 2), mk(y.sum, 5)];
const all = [];
for (let i = 0; i < 90; i++) all.push(i % 9 === 8 ? mover : list[i % 9]);
const packet = new Packet(Buffer.alloc(400, 0x03));
ser(all, packet);
console.log(hex(packet));
