'use strict';
// The writers and the packet, a module of their own as in mysql2's packet.js.
class Packet {
  constructor(buffer) {
    this.buffer = buffer;
    this.offset = 0;
    // the members one row reads when the packet is also the element
    this.writer = undefined;
    this.byteLength = undefined;
    this.isNull = false;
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
  writeInt32(n) {
    this.buffer.writeUInt32LE(n, this.offset);
    this.offset += 4;
  }
  writeDouble(n) {
    this.buffer.writeDoubleLE(n, this.offset);
    this.offset += 8;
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
  writeLengthCodedBuffer(b) {
    this.writeLengthCodedNumber(b.length);
    b.copy(this.buffer, this.offset);
    this.offset += b.length;
  }
}

module.exports = Packet;
