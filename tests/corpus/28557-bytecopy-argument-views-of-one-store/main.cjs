// Byte copy of a period, row 28557. Rule: a Buffer argument and the destination may be views of one store.
// A wrong copy prints: 0b 0c for every view turn where Node copies 07 0c once a turn has written into the argument.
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

for (let r = 0; r < 3; r++) {
  const store = Buffer.alloc(64);
  for (let i = 0; i < 64; i++) store[i] = i;
  const packet = packetOf(0);
  packet.buffer = store.subarray(0, 48);
  const view = param(store.subarray(11, 13), P.writeBuffer);
  show('views', serialize(packet, repeat(16, [view, param(7, P.writeInt8)])));
}
