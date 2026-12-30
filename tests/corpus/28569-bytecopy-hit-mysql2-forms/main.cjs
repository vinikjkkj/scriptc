// Byte copy of a period, row 28569. mysql2's writers as written: offset++, a returned inner call, a method value carried through a typed
// local, a number capture that changes between two turns, a BigInt operand. The turns are built to hit.
'use strict';
const Packet = require('./packet.cjs');

function integerEncoder(bytes) {
  return (v) => { const wire = BigInt.asUintN(bytes * 8, BigInt(v)); return { value: bytes === 8 ? wire : Number(wire), length: bytes, writer(x) { this.writeUIntLE(x, bytes); } }; };
}
const enc = { 4: integerEncoder(4), 8: integerEncoder(8) };
// a number capture that changes between two turns of the same closure: a copy taken before the change must not be reused after it
function biased() {
  let bias = 1;
  return {
    write(v) { this.writeInt8(v + bias); },
    bump(v) { bias = (bias + 1) | 0; this.writeInt8(bias + v); },
  };
}
const cell = biased();
function param(v) {
  let writer = Packet.prototype.writeLengthCodedBuffer;
  let byteLength;
  if (v === 'biased') return { value: 3, byteLength, writer: cell.write, isNull: false };
  if (v === 'bump') return { value: 1, byteLength, writer: cell.bump, isNull: false };
  if (typeof v === 'string') { byteLength = Buffer.byteLength(v, 'utf8'); writer = Packet.prototype.writeLengthCodedUtf8String; }
  else if (typeof v === 'boolean') { v = v | 0; writer = Packet.prototype.writeInt8; }
  else return { byteLength, isNull: false, ...enc[v % 2 ? 8 : 4](v) };
  return { value: v, byteLength, writer, isNull: false };
}
function ser(all, n) {
  const packet = new Packet(Buffer.alloc(n), 0, n);
  for (let i = 0; i < all.length; i++) {
    const parameter = all[i];
    if (!parameter.isNull) parameter.writer.call(packet, parameter.value, parameter.byteLength);
  }
  return packet.buffer.toString('hex');
}
const all = [];
const kinds = ['abc', 7, true, 8, 'biased', 'biased', 'bump'];
for (let i = 0; i < 28; i++) all.push(param(kinds[i % kinds.length]));
for (let k = 0; k < 3; k++) console.log(ser(all, 300));
