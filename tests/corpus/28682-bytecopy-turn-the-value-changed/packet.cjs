'use strict';
class Packet {
  constructor(buffer) {
    this.buffer = buffer;
    this.offset = 0;
  }
  writeInt8(n) { this.buffer.writeUInt8(n, this.offset); this.offset++; }
  writeInt16(n) { this.buffer.writeUInt16LE(n, this.offset); this.offset += 2; }
  writeInt32(n) { this.buffer.writeUInt32LE(n, this.offset); this.offset += 4; }
}
module.exports = Packet;
