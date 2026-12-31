'use strict';
class Packet {
  constructor(buffer) {
    this.buffer = buffer;
    this.offset = 0;
  }
  writeInt32(n) { this.buffer.writeUInt32LE(n, this.offset); this.offset += 4; }
  writeInt16(n) { this.buffer.writeUInt16LE(n, this.offset); this.offset += 2; }
  writeInt8(n) { this.buffer.writeUInt8(n, this.offset); this.offset++; }
  writeSigned(n) { this.buffer.writeInt8(n, this.offset); this.offset++; }
  writeDouble(n) { this.buffer.writeDoubleLE(n, this.offset); this.offset += 8; }
  writeFloat(n) { this.buffer.writeFloatLE(n, this.offset); this.offset += 4; }
  writeBig(n) { this.buffer.writeBigInt64LE(n, this.offset); this.offset += 8; }
  writeScaled(n) { this.buffer.writeUInt8(Math.floor(n), this.offset); this.offset++; }
  writeLengthCodedUtf8String(string, byteLength) {
    if (byteLength === undefined) {
      byteLength = Buffer.byteLength(string, 'utf8');
    }
    this.writeInt8(byteLength & 0xff);
    this.buffer.utf8Write(string, this.offset, byteLength);
    this.offset += byteLength;
  }
}
module.exports = Packet;
