// One turn copied when A[i] === A[i-P], row 28631. Rule: a record that is not an earlier one is written by its own turn, and the period is found again after it.
// A wrong copy copies a fresh record from the turn a period before.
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

// Execute.toPacket of mysql2, the two loops over allParams as written.
function toPacket(allParams, numParams, useQueryAttributes, attrNameBuffers, size) {
  const totalParams = allParams.length;
  const packet = packetOf(size);
  if (totalParams > 0) {
    packet.writeInt8(1); // new-params-bound-flag
    for (let i = 0; i < totalParams; i++) {
      const parameter = allParams[i];
      packet.writeInt8(parameter.type);
      packet.writeInt8(parameter.unsigned ? 0x80 : 0);
      if (useQueryAttributes) {
        if (i < numParams) {
          packet.writeInt8(0);
        } else {
          packet.writeLengthCodedBuffer(attrNameBuffers[i - numParams]);
        }
      }
    }
    for (let i = 0; i < totalParams; i++) {
      const parameter = allParams[i];
      if (!parameter.isNull) {
        parameter.writer.call(packet, parameter.value, parameter.byteLength);
      }
    }
  }
  return packet;
}

function typed(type, unsigned, value, writer, byteLength) {
  return { type: type, unsigned: unsigned, value: value, writer: writer, byteLength: byteLength, isNull: false };
}
const nothing = { type: 6, unsigned: false, value: null, writer: P.writeLengthCodedBuffer, byteLength: undefined, isNull: true };
const text = typed(253, false, 'hello', P.writeLengthCodedUtf8String, 5);
const long = typed(253, false, 'x'.repeat(300), P.writeLengthCodedUtf8String, 300);
const real = typed(5, false, 2.5, P.writeDouble, undefined);
const tiny = typed(1, false, 1, P.writeInt8, undefined);
const blob = typed(253, false, Buffer.from('0a0b0c', 'hex'), P.writeLengthCodedBuffer, undefined);
const whole = typed(3, true, 0xfffffffe, P.writeInt32, undefined);

const row = [text, tiny, real];
const all = repeat(60, row);
for (let i = 7; i < all.length; i += 17) all[i] = typed(1, i % 2 === 0, i % 100, P.writeInt8, undefined);
for (let i = 11; i < all.length; i += 29) all[i] = nothing;
for (let r = 0; r < 3; r++) show('mixed', toPacket(all, all.length, false, null, 4000));
