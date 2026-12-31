// One turn copied when A[i] === A[i-P], row 28606. Rule: a writer reads nothing of the buffer.
// A wrong copy repeats the second byte where Node writes a rising count.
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

function next(v) {
  this.buffer.writeUInt8(this.buffer[this.offset - 1] + v, this.offset);
  this.offset++;
}
const all = repeat(24, [record(1, next)]);
for (let r = 0; r < 3; r++) {
  const packet = packetOf(25);
  packet.writeInt8(10);
  show('chain', serialize(packet, all));
}
