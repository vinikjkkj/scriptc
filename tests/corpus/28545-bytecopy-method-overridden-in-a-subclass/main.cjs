// Byte copy of a period, row 28545. Rule: every method the writer reaches by name is resolved against the packet's own class chain at entry.
// A wrong copy prints: seen 0 or 1 a statement where Node sees every turn.
'use strict';
const Packet = require('./packet.cjs');

function packetOf(size) {
  return new Packet(Buffer.alloc(size));
}

// A store the caller makes on an object it does not know the shape of.
function replace(target, name, fn) {
  const before = target[name];
  target[name] = fn;
  return before;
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

// The writers as values, read off a packet as encode_parameter.js reads them off the prototype.
const P = packetOf(0);

let seen = 0;
class Counting extends Packet {
  writeInt8(n) {
    seen++;
    super.writeInt8(n);
  }
}
const all = repeat(24, [param('', P.writeLengthCodedUtf8String, 0), param('ab', P.writeLengthCodedUtf8String, 2)]);
for (let r = 0; r < 3; r++) {
  show('plain', serialize(packetOf(96), all));
  show('counting', serialize(new Counting(Buffer.alloc(96)), all));
}
console.log('seen', seen);
