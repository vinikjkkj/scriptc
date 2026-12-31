// One turn copied when A[i] === A[i-P], row 28619. Rule: a Proxy is not a plain object: its reads run code.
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
const proxy = new Proxy(record(0, P.writeInt8), {
  get(target, key) {
    return key === 'value' ? n++ : target[key];
  },
});
for (let r = 0; r < 3; r++) {
  n = 0;
  show('proxy', serialize(packetOf(24), repeat(24, [proxy])));
}
