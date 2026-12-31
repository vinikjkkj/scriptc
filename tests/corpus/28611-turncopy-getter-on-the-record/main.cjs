// One turn copied when A[i] === A[i-P], row 28611. Rule: a read of the element is a data slot, never an accessor.
// A wrong copy prints 00 00 00 where Node prints 00 01 02.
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

let n = 0;
const counting = {
  get value() {
    return n++;
  },
  writer: P.writeInt8,
  byteLength: undefined,
  isNull: false,
};
let turns = 0;
const switching = {
  value: 5,
  get writer() {
    return turns++ % 3 === 0 ? P.writeInt16 : P.writeInt8;
  },
  byteLength: undefined,
  isNull: false,
};
let asked = 0;
const sometimes = {
  value: 6,
  writer: P.writeInt8,
  byteLength: undefined,
  get isNull() {
    return asked++ % 2 === 1;
  },
};
for (let r = 0; r < 3; r++) {
  n = 0;
  turns = 0;
  asked = 0;
  show('value', serialize(packetOf(24), repeat(24, [counting])));
  show('writer', serialize(packetOf(48), repeat(24, [switching])));
  show('isNull', serialize(packetOf(24), repeat(24, [sometimes])));
}
