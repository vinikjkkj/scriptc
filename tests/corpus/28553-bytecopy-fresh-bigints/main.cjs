// Byte copy of a period, row 28553. Rule: a BigInt operand is compared by content.
// A wrong copy prints: one number repeated: a freed BigInt's address reused by the next.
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

let n = 0;
function wide(v) {
  this.writeUIntLE(v, 8);
}
const fresh = {
  get value() {
    return BigInt(1000 + n++);
  },
  writer: wide,
  byteLength: undefined,
  isNull: false,
};
const all = repeat(24, [fresh]);
for (let r = 0; r < 3; r++) {
  n = 0;
  show('big', serialize(packetOf(192), all));
}
