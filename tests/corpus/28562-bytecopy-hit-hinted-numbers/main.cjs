// Byte copy of a period, row 28562. Rule: MUST HIT: numbers with a hinted writer, a new closure per parameter with the same captures.
// A wrong copy prints: anything but what Node prints; a piece keyed on closure addresses misses every turn.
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

function hinted(n, bytes) {
  return param(n, function (v) {
    this.writeUIntLE(v, bytes);
  });
}
const all = [];
for (let i = 0; i < 100; i++) all.push(hinted(7, 4), hinted(1, 4), hinted(300, 2), param(5n, function (v) {
  this.writeUIntLE(v, 8);
}));
for (let r = 0; r < 3; r++) {
  const packet = serialize(packetOf(1800), all);
  console.log(packet.offset, packet.buffer.toString('base64'));
}
