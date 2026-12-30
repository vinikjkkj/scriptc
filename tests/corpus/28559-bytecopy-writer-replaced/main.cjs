// Byte copy of a period, row 28559. Rule: a writer replaced on one element or one packet is compared or checked, not assumed.
// A wrong copy prints: the common writer's byte at the replaced element, or 05 where the packet's own writeInt8 writes 06.
'use strict';
const Packet = require('./packet.cjs');

function packetOf(size) {
  return new Packet(Buffer.alloc(size));
}

// A store the caller makes on an object it does not know the shape of.
function replace(target, name, fn) {
  const before = target[name];
  target[name] = fn;
  return before;
}

function param(value, writer, byteLength) {
  return { value: value, writer: writer, byteLength: byteLength, isNull: false };
}

// The values statement of mysql2's Execute.toPacket.
function serialize(packet, allParams) {
  for (let i = 0; i < allParams.length; i++) {
    const parameter = allParams[i];
    if (!parameter.isNull) {
      parameter.writer.call(packet, parameter.value, parameter.byteLength);
    }
  }
  return packet;
}

function show(label, packet) {
  console.log(label, packet.offset, packet.buffer.toString('hex'));
}

// `period` repeated: what a window of turns sees.
function repeat(times, period) {
  const all = [];
  for (let i = 0; i < times; i++) {
    for (let j = 0; j < period.length; j++) all.push(period[j]);
  }
  return all;
}

// The writers as values, read off a packet as encode_parameter.js reads them off the prototype.
const P = packetOf(0);

function other(v) {
  this.writeInt8(v + 100);
}
const usual = param(5, P.writeInt8);
const all = repeat(24, [usual]);
all[13] = param(5, other);
const through = repeat(24, [param(5, function (v) {
  this.writeInt8(v);
})]);
for (let r = 0; r < 3; r++) {
  show('element', serialize(packetOf(24), all));
  const packet = packetOf(24);
  replace(packet, 'writeInt8', function (n) {
    this.buffer.writeUInt8(n + 1, this.offset);
    this.offset++;
  });
  show('packet', serialize(packet, through));
}
