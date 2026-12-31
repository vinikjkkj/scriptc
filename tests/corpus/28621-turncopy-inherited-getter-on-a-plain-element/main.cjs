// One turn copied when A[i] === A[i-P], row 28621. Rule: a record with a prototype is not taken: a member it inherits or lacks may run code.
// A wrong copy repeats one value of the getter where Node reads it again.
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

let n = 0;
let asked = 0;
const byValue = Object.create({
  get value() {
    return n++;
  },
});
byValue.writer = P.writeInt8;
byValue.byteLength = undefined;
byValue.isNull = false;
const byLength = Object.create({
  get byteLength() {
    asked++;
    return undefined;
  },
});
byLength.value = 9;
byLength.writer = P.writeInt8;
byLength.isNull = false;
const one = record(1, P.writeInt8);
const two = record(2.5, P.writeDouble);
// plain records repeat, then each inherited one twice in a row
const all = repeat(6, [one, two, one, two, one, two, byValue, byValue, one, two, byLength, byLength]);
for (let r = 0; r < 3; r++) {
  n = 0;
  asked = 0;
  show('inherited', serialize(packetOf(600), all));
  console.log('read', n, asked);
}
