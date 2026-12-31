// One turn copied when A[i] === A[i-P], row 28632. Rule: a period of any length, past the eight a window holds too.
// A wrong copy differs from Node where the period is not the one assumed.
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

const kinds = [text, tiny, real, whole, blob, nothing];
for (let period = 1; period <= 9; period++) {
  const group = [];
  for (let j = 0; j < period; j++) group.push(j < kinds.length ? kinds[j] : typed(1, false, j, P.writeInt8, undefined));
  const all = repeat(Math.ceil(64 / period), group);
  show('period' + period, toPacket(all, all.length, false, null, 2000));
}
