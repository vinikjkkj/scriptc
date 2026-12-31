// One turn copied when A[i] === A[i-P], row 28616. Rule: the turn that does not fit runs, and throws where Node throws.
// A wrong copy writes past the end, throws on another turn, or leaves another position.
'use strict';
const Packet = require('./writers.cjs');

function packetOf(size) {
  return new Packet(Buffer.alloc(size * 16));
}

// The writers as values, read off a packet as encode_parameter.js reads them off the prototype.
const P = packetOf(0);

function record(value, writer, byteLength) {
  return { value: value, writer: writer, byteLength: byteLength, isNull: false };
}

// `period` repeated, the same objects in every period.
function repeat(times, period) {
  const all = [];
  for (let i = 0; i < times * 16; i++) {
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

const half = record(0x0201, P.writeInt16);
const three = record(0x030201, P.writeInt24);
function tryOn(size, all) {
  const packet = packetOf(size);
  try {
    serialize(packet, all);
    console.log('no throw');
  } catch (error) {
    console.log(error.name, error.code);
  }
  show('range', packet);
}
for (let r = 0; r < 3; r++) {
  tryOn(5, repeat(4, [half]));
  tryOn(11, repeat(6, [three]));
}
