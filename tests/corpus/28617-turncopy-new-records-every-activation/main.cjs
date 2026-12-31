// One turn copied when A[i] === A[i-P], row 28617. Rule: what an activation recorded dies with it.
// A wrong copy writes the bytes of an earlier call's record.
'use strict';
const Packet = require('./writers.cjs');

function packetOf(size) {
  return new Packet(Buffer.alloc(size * 4));
}

// The writers as values, read off a packet as encode_parameter.js reads them off the prototype.
const P = packetOf(0);

function record(value, writer, byteLength) {
  return { value: value, writer: writer, byteLength: byteLength, isNull: false };
}

// `period` repeated, the same objects in every period.
function repeat(times, period) {
  const all = [];
  for (let i = 0; i < times * 4; i++) {
    for (let j = 0; j < period.length; j++) all.push(period[j]);
  }
  return all;
}

function show(label, packet) {
  console.log(label, packet.offset, packet.buffer.toString('hex'));
}

// The values loop of mysql2's Execute.toPacket.
function serialize(packet, allParams) {
  for (let i = 0; i < allParams.length; i++) {
    const parameter = allParams[i];
    if (!parameter.isNull) {
      parameter.writer.call(packet, parameter.value, parameter.byteLength);
    }
  }
  return packet;
}

function once(value) {
  const one = record(value, P.writeInt8);
  const two = record(value + 1, P.writeInt16);
  return serialize(packetOf(30), repeat(10, [one, two]));
}
for (let r = 0; r < 40; r++) {
  const packet = once(r);
  show('call', packet);
}
