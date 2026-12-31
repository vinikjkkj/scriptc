// One turn copied when A[i] === A[i-P], row 28623. Rule: entries are of one destination buffer, and a turn that swaps it is not recorded.
// A wrong copy fills a new chunk from positions of the old one, or leaves it zero.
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

const chunks = [];
function swap(v) {
  chunks.push(this.buffer.toString('hex'));
  this.buffer = Buffer.alloc(80);
  this.offset = 0;
  this.writeInt8(v);
}
const one = record(1, P.writeInt8);
const two = record(2.5, P.writeDouble);
const swapper = record(200, swap);
const all = repeat(8, [one, two, one, two, one, two, swapper]);
for (let r = 0; r < 3; r++) {
  chunks.length = 0;
  show('tail', serialize(packetOf(80), all));
  console.log(chunks.join(' '));
}
