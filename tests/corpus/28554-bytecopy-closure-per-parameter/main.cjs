// Byte copy of a period, row 28554. Rule: a writer is keyed by its target and captures, never by the closure's address.
// A wrong copy prints: a 4-byte width used for an 8 or 2 byte writer once a freed closure's address is reused.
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

let n = 0;
const widths = [4, 2, 1, 2, 4];
function hinted(bytes) {
  return {
    value: 7,
    writer(v) {
      this.writeUIntLE(v, bytes);
    },
  };
}
const fresh = {
  value: 7,
  get writer() {
    return hinted(widths[n++ % widths.length]).writer;
  },
  byteLength: undefined,
  isNull: false,
};
const all = repeat(40, [fresh]);
for (let r = 0; r < 3; r++) {
  n = 0;
  show('width', serialize(packetOf(128), all));
}
