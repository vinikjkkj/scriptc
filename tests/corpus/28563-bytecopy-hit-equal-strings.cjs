// Byte copy of a period, row 28563. Rule: MUST HIT: strings of the same content in different objects.
// A wrong copy prints: anything but what Node prints; a piece keyed on string addresses misses every turn.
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

const words = ['status', 'broadcast', 'me'];
const all = [];
for (let i = 0; i < 300; i++) {
  const s = words[i % 3].split('').join('');
  all.push(param(s, P.writeLengthCodedUtf8String, s.length));
}
for (let r = 0; r < 3; r++) {
  const packet = serialize(new Packet(2400), all);
  console.log(packet.offset, packet.buffer.toString('base64'));
}
