// Byte copy of a period, row 28541. Rule: a length-limited store counts only if it wrote as many bytes as the turn advances.
// A wrong copy prints: the bytes left by the first turn repeated, where Node keeps each position's old bytes.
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

function fixed(s) {
  this.buffer.utf8Write(s, this.offset, 4);
  this.offset += 4;
}
const all = repeat(24, [param('ab', fixed)]);
for (let r = 0; r < 3; r++) {
  const packet = packetOf(96);
  for (let i = 0; i < 96; i++) packet.buffer[i] = 33 + i;
  show('short', serialize(packet, all));
}
