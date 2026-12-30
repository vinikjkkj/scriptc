// Byte copy of a period, row 28543. Rule: a writer that replaces this.buffer is refused.
// A wrong copy prints: later chunks filled from the position the first chunk was written at, or left zero.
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

const chunks = [];
function chunked(v) {
  if (this.offset === this.buffer.length) {
    chunks.push(this.buffer.toString('hex'));
    this.buffer = Buffer.alloc(4);
    this.offset = 0;
  }
  this.writeInt8(v);
}
const all = repeat(12, [param(5, chunked), param(6, chunked), param(7, chunked)]);
for (let r = 0; r < 3; r++) {
  chunks.length = 0;
  const packet = serialize(packetOf(4), all);
  show('tail', packet);
  console.log(chunks.join(' '));
}
