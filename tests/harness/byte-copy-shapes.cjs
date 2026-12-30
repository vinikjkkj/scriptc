// the shapes of mysql2's writers: offset++, a returned inner call, a method value carried through a typed local, a number capture, a BigInt
'use strict';
class Packet {
  constructor(buffer, start, end) { this.buffer = buffer; this.start = start; this.end = end; this.offset = start; }

  writeInt32(n) {
    this.buffer.writeUInt32LE(n, this.offset);
    this.offset += 4;
  }

  writeInt24(n) {
    this.writeInt8(n & 0xff);
    this.writeInt16(n >> 8);
  }

  writeInt16(n) {
    this.buffer.writeUInt16LE(n, this.offset);
    this.offset += 2;
  }

  writeInt8(n) {
    this.buffer.writeUInt8(n, this.offset);
    this.offset++;
  }

  writeDouble(n) {
    this.buffer.writeDoubleLE(n, this.offset);
    this.offset += 8;
  }

  writeNull() {
    this.buffer[this.offset] = 0xfb;
    this.offset++;
  }

  writeLengthCodedUtf8String(string, byteLength) {
    if (byteLength === undefined) {
      byteLength = Buffer.byteLength(string, 'utf8');
    }
    this.writeLengthCodedNumber(byteLength);
    this.buffer.utf8Write(string, this.offset, byteLength);
    this.offset += byteLength;
  }

  writeLengthCodedNumber(n) {
    if (n < 0xfb) {
      return this.writeInt8(n);
    }
    if (n < 0xffff) {
      this.writeInt8(0xfc);
      return this.writeInt16(n);
    }
    if (n < 0xffffff) {
      this.writeInt8(0xfd);
      return this.writeInt24(n);
    }
    if (n === null) {
      return this.writeInt8(0xfb);
    }
    this.writeInt8(0xfe);
    this.buffer.writeUInt32LE(n >>> 0, this.offset);
    this.offset += 4;
    this.buffer.writeUInt32LE(Math.floor(n / 0x100000000), this.offset);
    this.offset += 4;
    return this.offset;
  }

  writeUIntLE(n, bytes) {
    if (bytes === 8) {
      this.buffer.writeBigUInt64LE(n, this.offset);
    } else {
      this.buffer.writeUIntLE(Number(n), this.offset, bytes);
    }
    this.offset += bytes;
  }

  writeLengthCodedBuffer(b) {
    this.writeLengthCodedNumber(b.length);
    b.copy(this.buffer, this.offset);
    this.offset += b.length;
  }
}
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
