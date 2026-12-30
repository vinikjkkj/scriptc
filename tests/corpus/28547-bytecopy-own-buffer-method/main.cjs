// Byte copy of a period, row 28547. Rule: an own member of the buffer may not replace a method the writer names.
// A wrong copy prints: seen 1 a statement where Node sees 24.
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
const all = repeat(24, [param(4, P.writeInt8)]);
for (let r = 0; r < 3; r++) {
  const packet = packetOf(24);
  const plain = packet.buffer.writeUInt8;
  replace(packet.buffer, 'writeUInt8', function (v, o) {
    seen++;
    return plain.call(this, v, o);
  });
  show('own', serialize(packet, all));
}
console.log('seen', seen);
