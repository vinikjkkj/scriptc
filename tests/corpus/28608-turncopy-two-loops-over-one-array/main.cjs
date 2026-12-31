// One turn copied when A[i] === A[i-P], row 28608. Rule: what a loop recorded is its own: a second loop over the same elements records again.
// A wrong copy writes the type bytes a second time where the values go.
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

function both(packet, all) {
  for (let i = 0; i < all.length; i++) {
    const parameter = all[i];
    packet.writeInt8(parameter.type);
    packet.writeInt8(parameter.unsigned ? 0x80 : 0);
  }
  for (let i = 0; i < all.length; i++) {
    const parameter = all[i];
    parameter.writer.call(packet, parameter.value, parameter.byteLength);
  }
  return packet;
}
const a = { type: 1, unsigned: false, value: 200, writer: P.writeInt16, byteLength: undefined };
const b = { type: 8, unsigned: true, value: 201, writer: P.writeInt16, byteLength: undefined };
const all = repeat(12, [a, b]);
for (let r = 0; r < 3; r++) show('both', both(packetOf(96), all));
