// Byte copy of a period, row 28564. Rule: MISS PATH: no turn equals an earlier one.
// A wrong copy prints: anything but what Node prints; the cost of this row is the price of looking.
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

let sum = 0;
for (let r = 0; r < 200; r++) {
  const all = [];
  for (let i = 0; i < 100; i++) {
    const k = r * 100 + i;
    if (i % 3 === 0) all.push(param(k + 0.5, P.writeDouble));
    else if (i % 3 === 1) all.push(param('id' + k, P.writeLengthCodedUtf8String, ('id' + k).length));
    else all.push(param(k % 251, P.writeInt8));
  }
  const packet = serialize(packetOf(1000), all);
  for (let i = 0; i < packet.offset; i++) sum = (sum * 31 + packet.buffer[i]) % 1000000007;
  if (r % 50 === 0) console.log(r, packet.offset);
}
console.log('sum', sum);
