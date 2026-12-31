// One turn copied when A[i] === A[i-P], row 28620. Rule: a record changed between two calls is read again.
// A wrong copy writes the bytes the record had in the call before.
'use strict';
const Packet = require('./writers.cjs');

function packetOf(size) {
  return new Packet(Buffer.alloc(size * 3));
}

// The writers as values, read off a packet as encode_parameter.js reads them off the prototype.
const P = packetOf(0);

function record(value, writer, byteLength) {
  return { value: value, writer: writer, byteLength: byteLength, isNull: false };
}

// `period` repeated, the same objects in every period.
function repeat(times, period) {
  const all = [];
  for (let i = 0; i < times * 3; i++) {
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

const one = record(1, P.writeInt8);
const two = record('ab', P.writeLengthCodedUtf8String, 2);
const all = repeat(12, [one, two]);
for (let r = 0; r < 6; r++) {
  one.value = r;
  two.value = r % 2 === 0 ? 'ab' : 'cd';
  show('later', serialize(packetOf(48), all));
}
