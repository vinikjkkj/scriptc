// A turn that reads the member of the empty name. A value that runs code when it is converted is read on every turn, and a
// plain one is copied.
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
    parameter.w.call(packet, parameter['']);
  }
  return packet;
}

function show(label, all, count) {
  for (let r = 0; r < 3; r++) {
    const p = serialize(packetOf(600), all);
    console.log(label, p.offset, p.buffer.toString('hex'), count());
  }
}

let converted = 0;
const counting = { w: P.writeInt8, '': { valueOf() { return converted++ & 0x3f; } } };
show('converted', repeat(30, [counting, counting]), () => converted);

const plain = { w: P.writeInt8, '': 7 };
show('plain', repeat(30, [plain, plain]), () => 0);

