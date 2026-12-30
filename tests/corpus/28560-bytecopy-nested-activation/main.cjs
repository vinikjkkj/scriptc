// Byte copy of a period, row 28560. Rule: the window belongs to one activation of the statement.
// A wrong copy prints: bytes of the inner packet's turns in the outer packet, or the other way round.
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

let inner = '';
let deep = false;
const small = repeat(12, [param(2, P.writeInt8), param(3, P.writeInt16)]);
const nesting = {
  get value() {
    if (!deep) {
      deep = true;
      inner = serialize(packetOf(36), small).buffer.toString('hex');
      deep = false;
    }
    return 8;
  },
  writer: P.writeInt8,
  byteLength: undefined,
  isNull: false,
};
const all = repeat(12, [param(2, P.writeInt16), nesting]);
for (let r = 0; r < 3; r++) {
  show('outer', serialize(packetOf(36), all));
  console.log('inner', inner);
}
