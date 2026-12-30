// Byte copy of a period, row 28558. Rule: a turn that threw is never kept, and what it wrote stays written.
// A wrong copy prints: a caught count or bytes that differ: a half turn replayed.
'use strict';
class Packet {
  constructor(size) {
    this.buffer = Buffer.alloc(size);
    this.offset = 0;
  }
  writeInt8(n) {
    this.buffer.writeUInt8(n, this.offset);
    this.offset++;
  }
  writeInt16(n) {
    this.buffer.writeUInt16LE(n, this.offset);
    this.offset += 2;
  }
  writeInt24(n) {
    this.writeInt8(n & 0xff);
    this.writeInt16(n >> 8);
  }
  writeDouble(n) {
    this.buffer.writeDoubleLE(n, this.offset);
    this.offset += 8;
  }
  writeBuffer(b) {
    b.copy(this.buffer, this.offset);
    this.offset += b.length;
  }
  writeUIntLE(n, bytes) {
    if (bytes === 8) {
      this.buffer.writeBigUInt64LE(n, this.offset);
    } else {
      this.buffer.writeUIntLE(Number(n), this.offset, bytes);
    }
    this.offset += bytes;
  }
  writeLengthCodedNumber(n) {
    if (n < 0xfb) {
      return this.writeInt8(n);
    }
    if (n < 0xffff) {
      this.writeInt8(0xfc);
      return this.writeInt16(n);
    }
    this.writeInt8(0xfd);
    return this.writeInt24(n);
  }
  writeLengthCodedUtf8String(string, byteLength) {
    if (byteLength === undefined) {
      byteLength = Buffer.byteLength(string, 'utf8');
    }
    this.writeLengthCodedNumber(byteLength);
    this.buffer.utf8Write(string, this.offset, byteLength);
    this.offset += byteLength;
  }
}

function param(value, writer, byteLength) {
  return { value: value, writer: writer, byteLength: byteLength, isNull: false };
}

// The values statement of mysql2's Execute.toPacket.
function serialize(packet, allParams) {
  for (let i = 0; i < allParams.length; i++) {
    const parameter = allParams[i];
    if (!parameter.isNull) {
      parameter.writer.call(packet, parameter.value, parameter.byteLength);
    }
  }
  return packet;
}

function show(label, packet) {
  console.log(label, packet.offset, packet.buffer.toString('hex'));
}

// `period` repeated: what a window of turns sees.
function repeat(times, period) {
  const all = [];
  for (let i = 0; i < times; i++) {
    for (let j = 0; j < period.length; j++) all.push(period[j]);
  }
  return all;
}

const P = Packet.prototype;

function half(v) {
  this.writeInt8(1);
  this.writeInt8(v);
}
const good = param(2, half);
const bad = param(256, half);
const all = repeat(8, [good, good, good]).concat([bad], repeat(4, [good]));
for (let r = 0; r < 3; r++) {
  const packet = new Packet(96);
  try {
    serialize(packet, all);
  } catch (e) {
    console.log('threw', e.name, e.code);
  }
  show('after', packet);
}
