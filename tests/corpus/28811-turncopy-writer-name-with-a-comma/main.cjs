// A writer held under a name with a comma: the member list of the turn copy cannot carry the name, so the loop is not taken.
'use strict';
const Packet = require('./writers.cjs');

function packetOf(size) {
  return new Packet(Buffer.alloc(size));
}

const P = packetOf(0);

function repeat(times, period) {
  const all = [];
  for (let i = 0; i < times; i++) {
    for (let j = 0; j < period.length; j++) all.push(period[j]);
  }
  return all;
}

function serialize(packet, allParams) {
  for (let i = 0; i < allParams.length; i++) {
    const parameter = allParams[i];
    parameter['w,x'].call(packet, parameter.value);
  }
  return packet;
}

const one = { value: 1, 'w,x': P.writeInt8 };
const two = { value: 2, 'w,x': P.writeInt8 };
const all = repeat(30, [one, two]);
for (let r = 0; r < 3; r++) {
  const p = serialize(packetOf(600), all);
  console.log('comma', p.offset, p.buffer.toString('hex'));
}
