// Byte copy of a period, row 28572. Rule: what is no plain array runs as written, and no length is read before the loop.
// A wrong copy prints: anything but what Node prints.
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

// `n` turns of a period of three.
function list(n) {
  const P = packetOf(0);
  const pad = [param('', P.writeLengthCodedUtf8String, 0), param('', P.writeLengthCodedUtf8String, 0), param(-1, P.writeDouble)];
  const all = [];
  for (let i = 0; i < n; i++) all.push(pad[i % 3]);
  return all;
}

let lengths = 0;
const under = list(300);
const all = new Proxy(under, {
  get(target, key) {
    if (key === 'length') lengths++;
    return target[key];
  },
});
for (let r = 0; r < 3; r++) {
  const packet = serialize(packetOf(2000), all);
  console.log(packet.offset, packet.buffer.toString('base64'), lengths);
}
