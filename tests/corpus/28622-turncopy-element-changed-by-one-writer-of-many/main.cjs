// One turn copied when A[i] === A[i-P], row 28622. Rule: a turn whose writer is not an accepted one empties the window.
// A wrong copy writes the old value of a record that a writer changed.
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

const one = record(1, P.writeInt8);
const two = record(2.5, P.writeDouble);
function bump(v) {
  this.writeInt8(v);
  one.value++;
  two.value += 0.5;
}
const bumper = record(200, bump);
const all = repeat(8, [one, two, one, two, one, two, bumper]);
for (let r = 0; r < 3; r++) {
  one.value = 1;
  two.value = 2.5;
  show('changed', serialize(packetOf(600), all));
}
