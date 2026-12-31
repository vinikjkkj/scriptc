// One turn copied when A[i] === A[i-P], row 28601. Rule: the element is a plain object, never the destination buffer.
// A wrong copy prints 01 01 01 where Node prints 01 02 03.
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

function run(packet, all) {
  for (let i = 0; i < all.length; i++) {
    const element = all[i];
    element.writer.call(packet, element[0] + 1);
  }
  return packet;
}
for (let r = 0; r < 3; r++) {
  const packet = packetOf(6);
  const buffer = packet.buffer;
  buffer.writer = P.writeInt8;
  // element[0] is the first byte, written by the first turn
  show('bytes', run(packet, [buffer, buffer, buffer, buffer, buffer, buffer]));
}
