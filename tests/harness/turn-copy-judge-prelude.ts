/* A member the records lack, put on Object.prototype. A compiled program does not see it there (the same with the turn copy off, a defect of
 * its own), so these are no corpus rows: the answer to hold is the one of the build without the turn copy, and the turns must be refused. */
export const PRELUDE = `'use strict';
const Packet = require('./writers.cjs');

const P = new Packet(Buffer.alloc(0));

const whole = { type: 3, value: 7, writer: P.writeInt32 };
const real = { type: 5, value: 2.5, writer: P.writeDouble };

const all = [];
for (let i = 0; i < 40; i++) all.push(whole, real);

// mysql2's first loop: unsigned is a member neither record has
function toPacket(allParams) {
  const packet = new Packet(Buffer.alloc(1000));
  for (let i = 0; i < allParams.length; i++) {
    const parameter = allParams[i];
    packet.writeInt8(parameter.type);
    packet.writeInt8(parameter.unsigned ? 0x80 : 0);
  }
  for (let i = 0; i < allParams.length; i++) {
    const parameter = allParams[i];
    if (!parameter.isNull) parameter.writer.call(packet, parameter.value, parameter.byteLength);
  }
  return packet;
}

function show(label) {
  const packet = toPacket(all);
  console.log(label, packet.offset, packet.buffer.toString('hex'));
}

`;
