// Byte copy of a period, row 28568. A number the writer captured is assigned by a method of a class declared inside the same function,
// between two turns of the writer. A copy taken before the change must not be used after it.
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

function make() {
  let bias = 1;
  const write = function (v) {
    this.writeInt8(v + bias);
  };
  class Bumper {
    bump() {
      bias = (bias + 1) | 0;
    }
  }
  const bumper = new Bumper();
  const move = function (v) {
    bumper.bump();
    this.writeInt8(v);
  };
  return { write: write, move: move };
}
const cell = make();
const all = repeat(8, [param(3, cell.write), param(3, cell.write), param(4, cell.write), param(9, cell.move), param(3, cell.write)]);
for (let r = 0; r < 3; r++) show('turn', serialize(packetOf(96), all));
