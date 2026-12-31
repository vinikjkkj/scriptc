// One turn copied when A[i] === A[i-P], row 28634: records that lack a member the loops read, as mysql2's typed encoders build them (no
// byteLength, no isNull, no unsigned). A miss reads undefined; a wrong copy differs from Node in a type, a flag or a value byte.
'use strict';
const Packet = require('./writers.cjs');

const P = new Packet(Buffer.alloc(0));

function repeat(times, period) {
  const all = [];
  for (let i = 0; i < times; i++) {
    for (let j = 0; j < period.length; j++) all.push(period[j]);
  }
  return all;
}

function toPacket(allParams, size) {
  const packet = new Packet(Buffer.alloc(size));
  for (let i = 0; i < allParams.length; i++) {
    const parameter = allParams[i];
    packet.writeInt8(parameter.type);
    packet.writeInt8(parameter.unsigned ? 0x80 : 0);
  }
  for (let i = 0; i < allParams.length; i++) {
    const parameter = allParams[i];
    if (!parameter.isNull) {
      parameter.writer.call(packet, parameter.value, parameter.byteLength);
    }
  }
  return packet;
}

const whole = { type: 3, value: 7, writer: P.writeInt32 };
const real = { type: 5, value: 2.5, writer: P.writeDouble, unsigned: true };
const text = { type: 253, value: 'hello', writer: P.writeLengthCodedUtf8String, byteLength: 5, isNull: false };

const all = repeat(40, [whole, real, text]);
for (let r = 0; r < 3; r++) {
  const packet = toPacket(all, 4000);
  console.log(packet.offset, packet.buffer.toString('hex'));
}
