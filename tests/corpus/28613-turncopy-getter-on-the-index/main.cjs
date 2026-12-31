// One turn copied when A[i] === A[i-P], row 28613. Rule: a plain array has no accessor index.
// A wrong copy repeats one record where the getter hands another each read.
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

const one = record(1, P.writeInt8);
const two = record(2, P.writeInt8);
let reads = 0;
const all = repeat(12, [one]);
Object.defineProperty(all, 5, {
  get() {
    return reads++ % 2 === 0 ? two : one;
  },
});
for (let r = 0; r < 4; r++) show('index', serialize(packetOf(12), all));
console.log('reads', reads);
