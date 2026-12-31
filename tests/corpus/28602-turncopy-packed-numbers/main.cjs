// One turn copied when A[i] === A[i-P], row 28602. Rule: the compare is of an object the slot holds: a number or a typed array element is never a key.
// A wrong copy repeats the first number where Node writes each one.
'use strict';
const Packet = require('./writers.cjs');

function packetOf(size) {
  return new Packet(Buffer.alloc(size * 18));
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

function direct(packet, all) {
  for (let i = 0; i < all.length; i++) {
    const n = all[i];
    packet.writeInt8(n);
  }
  return packet;
}
function called(packet, all, writer) {
  for (let i = 0; i < all.length; i++) {
    const n = all[i];
    writer.call(packet, n);
  }
  return packet;
}
const small = repeat(6, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
const bytes = Uint8Array.from(small);
const halves = repeat(18, [1.5, 2.5, 3.5, 4.5]);
for (let r = 0; r < 3; r++) {
  show('direct', direct(packetOf(12), small));
  show('called', called(packetOf(12), small, P.writeInt8));
  show('typed', direct(packetOf(12), bytes));
  show('halves', called(packetOf(32), halves, P.writeDouble));
}
