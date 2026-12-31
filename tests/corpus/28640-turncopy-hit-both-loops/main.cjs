// One pointer a turn, row 28640. MUST HIT: the types statement and the values statement of mysql2's Execute.toPacket over parameters that are
// the same objects again, with the skipped branch that reads the index.
'use strict';
const Packet = require('./packet.cjs');

function param(value, type, writer, byteLength) {
  return { value: value, type: type, unsigned: false, writer: writer, byteLength: byteLength, isNull: false };
}
function none(type) {
  return { value: '', type: type, unsigned: false, writer: writeNothing, byteLength: undefined, isNull: true };
}
function writeNothing() {}

function serialize(all, flags, size) {
  const withAttributes = flags & 1;
  const numParams = all.length;
  const packet = new Packet(Buffer.alloc(size));
  for (let i = 0; i < all.length; i++) {
    const parameter = all[i];
    packet.writeInt8(parameter.type);
    packet.writeInt8(parameter.unsigned ? 0x80 : 0);
    if (withAttributes) {
      if (i < numParams) packet.writeInt8(i);
    }
  }
  for (let i = 0; i < all.length; i++) {
    const parameter = all[i];
    if (!parameter.isNull) {
      parameter.writer.call(packet, parameter.value, parameter.byteLength);
    }
  }
  console.log(packet.offset, packet.buffer.toString('base64'));
}

const P = new Packet(Buffer.alloc(0));
const one = param('ab', 253, P.writeLengthCodedUtf8String, 2);
const two = param(-1, 5, P.writeDouble);
const three = param(7, 1, P.writeInt8, 1);
const nil = none(6);
const period = [one, two, nil, three];
const all = [];
for (let i = 0; i < 80; i++) all.push(period[i % period.length]);
for (let r = 0; r < 3; r++) serialize(all, 0, 2000);
serialize(all, 1, 2000);
// the same values in other objects: nothing is the same object again
const fresh = [];
for (let i = 0; i < 72; i++) fresh.push(param('ab', 253, P.writeLengthCodedUtf8String, 2));
serialize(fresh, 0, 1500);
// a buffer too short for the whole run ends where Node ends it
try {
  serialize(all, 0, 100);
} catch (e) {
  console.log(e.name, e.code);
}
