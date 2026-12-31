// One turn copied when A[i] === A[i-P], row 28610. Rule: no variable that outlives the turn is assigned in the body.
// A wrong copy repeats one count or one bitmap byte.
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

function counted(packet, all) {
  let sequence = 0;
  for (let i = 0; i < all.length; i++) {
    const parameter = all[i];
    sequence++;
    parameter.writer.call(packet, sequence);
  }
  return packet;
}
// the null bitmap of mysql2's Execute.toPacket
function bitmapOf(packet, all) {
  let bitmap = 0;
  let bitValue = 1;
  for (let i = 0; i < all.length; i++) {
    if (all[i].isNull) {
      bitmap |= bitValue;
    }
    bitValue *= 2;
    if (bitValue === 256) {
      packet.writeInt8(bitmap);
      bitmap = 0;
      bitValue = 1;
    }
  }
  if (bitValue !== 1) {
    packet.writeInt8(bitmap);
  }
  return packet;
}
const set = record(3, P.writeInt8);
const none = { value: null, writer: undefined, byteLength: undefined, isNull: true };
for (let r = 0; r < 3; r++) {
  show('count', counted(packetOf(24), repeat(24, [set])));
  show('bitmap', bitmapOf(packetOf(16), repeat(30, [set, none, none])));
}
