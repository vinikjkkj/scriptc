// One turn copied when A[i] === A[i-P], row 28609. Rule: the turn depends on nothing but the element: a body that uses i elsewhere is not copied.
// A wrong copy writes the FF never or in every period, or repeats one index.
'use strict';
const Packet = require('./writers.cjs');

function packetOf(size) {
  return new Packet(Buffer.alloc(size * 6));
}

// The writers as values, read off a packet as encode_parameter.js reads them off the prototype.
const P = packetOf(0);

function record(value, writer, byteLength) {
  return { value: value, writer: writer, byteLength: byteLength, isNull: false };
}

// `period` repeated, the same objects in every period.
function repeat(times, period) {
  const all = [];
  for (let i = 0; i < times * 6; i++) {
    for (let j = 0; j < period.length; j++) all.push(period[j]);
  }
  return all;
}

function show(label, packet) {
  console.log(label, packet.offset, packet.buffer.toString('hex'));
}

function last(packet, all) {
  const total = all.length;
  for (let i = 0; i < total; i++) {
    const parameter = all[i];
    parameter.writer.call(packet, parameter.value);
    if (i === total - 1) packet.writeInt8(255);
  }
  return packet;
}
function numbered(packet, all) {
  for (let i = 0; i < all.length; i++) {
    const parameter = all[i];
    packet.writeInt8(i);
    parameter.writer.call(packet, parameter.value);
  }
  return packet;
}
function summed(packet, all) {
  for (let i = 0; i < all.length; i++) {
    const parameter = all[i];
    packet.writeInt8(parameter.value + i);
  }
  return packet;
}
const all = repeat(12, [record(3, P.writeInt8)]);
for (let r = 0; r < 3; r++) {
  show('last', last(packetOf(13), all));
  show('numbered', numbered(packetOf(24), all));
  show('summed', summed(packetOf(12), all));
}
