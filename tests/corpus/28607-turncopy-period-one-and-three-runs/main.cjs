// One turn copied when A[i] === A[i-P], row 28607. Rule: a run is filled forward, one turn after the other.
// A wrong copy leaves zeros or a stale tail after the first copied turn.
'use strict';
const Packet = require('./writers.cjs');

function packetOf(size) {
  return new Packet(Buffer.alloc(size * 2));
}

// The writers as values, read off a packet as encode_parameter.js reads them off the prototype.
const P = packetOf(0);

function record(value, writer, byteLength) {
  return { value: value, writer: writer, byteLength: byteLength, isNull: false };
}

// `period` repeated, the same objects in every period.
function repeat(times, period) {
  const all = [];
  for (let i = 0; i < times * 2; i++) {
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

const one = record(0x0807, P.writeInt16);
const three = [record(1, P.writeInt8), record('ab', P.writeLengthCodedUtf8String, 2), record(0x1234, P.writeInt16)];
for (let r = 0; r < 3; r++) {
  show('one', serialize(packetOf(80), repeat(40, [one])));
  show('three', serialize(packetOf(120), repeat(20, three)));
}
