// One turn copied when A[i] === A[i-P], row 28603. Rule: an empty slot never matches.
// A wrong copy prints 07 07 07 where Node prints 07 09 07.
'use strict';
const Packet = require('./writers.cjs');

function packetOf(size) {
  return new Packet(Buffer.alloc(size));
}

// The writers as values, read off a packet as encode_parameter.js reads them off the prototype.
const P = packetOf(0);

function record(value, writer, byteLength) {
  return { value: value, writer: writer, byteLength: byteLength, isNull: false };
}

// `period` repeated, the same objects in every period.
function repeat(times, period) {
  const all = [];
  for (let i = 0; i < times; i++) {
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

const seven = record(7, P.writeInt8);
const nine = record(9, P.writeInt8);
for (let k = 0; k < 8; k++) Array.prototype[k] = k % 2 === 0 ? seven : nine;
const all = new Array(8);
for (let r = 0; r < 3; r++) show('holes', serialize(packetOf(8), all));
for (let k = 0; k < 8; k++) delete Array.prototype[k];
