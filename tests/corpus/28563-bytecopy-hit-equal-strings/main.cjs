// Byte copy of a period, row 28563. Rule: MUST HIT: strings of the same content in different objects.
// A wrong copy prints: anything but what Node prints; a piece keyed on string addresses misses every turn.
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

const words = ['status', 'broadcast', 'me'];
const all = [];
for (let i = 0; i < 300; i++) {
  const s = words[i % 3].split('').join('');
  all.push(param(s, P.writeLengthCodedUtf8String, s.length));
}
for (let r = 0; r < 3; r++) {
  const packet = serialize(packetOf(2400), all);
  console.log(packet.offset, packet.buffer.toString('base64'));
}
