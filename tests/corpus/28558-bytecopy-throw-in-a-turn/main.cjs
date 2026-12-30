// Byte copy of a period, row 28558. Rule: a turn that threw is never kept, and what it wrote stays written.
// A wrong copy prints: a caught count or bytes that differ: a half turn replayed.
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

function half(v) {
  this.writeInt8(1);
  this.writeInt8(v);
}
const good = param(2, half);
const bad = param(256, half);
const all = repeat(8, [good, good, good]).concat([bad], repeat(4, [good]));
for (let r = 0; r < 3; r++) {
  const packet = packetOf(96);
  try {
    serialize(packet, all);
  } catch (e) {
    console.log('threw', e.name, e.code);
  }
  show('after', packet);
}
