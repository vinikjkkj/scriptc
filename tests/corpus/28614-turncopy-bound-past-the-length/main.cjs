// One turn copied when A[i] === A[i-P], row 28614. Rule: a copy never reads past the array.
// A wrong copy writes turns past the end, or does not throw.
'use strict';
const Packet = require('./writers.cjs');

function packetOf(size) {
  return new Packet(Buffer.alloc(size * 11));
}

// The writers as values, read off a packet as encode_parameter.js reads them off the prototype.
const P = packetOf(0);

function record(value, writer, byteLength) {
  return { value: value, writer: writer, byteLength: byteLength, isNull: false };
}

// `period` repeated, the same objects in every period.
function repeat(times, period) {
  const all = [];
  for (let i = 0; i < times * 11; i++) {
    for (let j = 0; j < period.length; j++) all.push(period[j]);
  }
  return all;
}

function show(label, packet) {
  console.log(label, packet.offset, packet.buffer.toString('hex'));
}

function bounded(packet, all, total) {
  for (let i = 0; i < total; i++) {
    const parameter = all[i];
    parameter.writer.call(packet, parameter.value);
  }
  return packet;
}
const all = repeat(6, [record(4, P.writeInt8)]);
for (let r = 0; r < 3; r++) {
  const packet = packetOf(16);
  try {
    bounded(packet, all, 10);
    console.log('no throw');
  } catch (error) {
    console.log(error.name);
  }
  show('bound', packet);
}
