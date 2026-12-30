'use strict';
// The writers, a module of their own as in mysql2's packet.js.
class Packet {
  constructor(buffer) {
    this.buffer = buffer;
    this.offset = 0;
    this.last = 0;
  }
  writeFixed(s, width) {
    this.buffer.utf8Write(s, this.offset, width);
    this.offset += width;
  }
  putFour(s) {
    this.writeFixed(s, 4);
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

module.exports = Packet;
