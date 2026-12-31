// One pointer a turn, row 28641. A turn that runs a writer no rule accepts changes a record already copied: every entry before it is void.
'use strict';
const Packet = require('./packet.cjs');

function param(value, writer) {
  return { value: value, writer: writer, byteLength: undefined, isNull: false };
}
const P = new Packet(Buffer.alloc(0));
const r = param(5, P.writeInt8);
let next = 10;
function changes(n) {
  r.value = next++;
  this.writeInt8(n);
}
function takesAway(n) {
  r.isNull = !r.isNull;
  this.writeInt8(n);
}
function swaps(n) {
  r.writer = r.writer === P.writeInt8 ? P.writeInt16 : P.writeInt8;
  this.writeInt8(n);
}

function many(period) {
  let all = period;
  while (all.length < 64) all = all.concat(period);
  return all;
}
function serialize(all) {
  const packet = new Packet(Buffer.alloc(1600));
  for (let i = 0; i < all.length; i++) {
    const parameter = all[i];
    if (!parameter.isNull) parameter.writer.call(packet, parameter.value, parameter.byteLength);
  }
  console.log(packet.offset, packet.buffer.toString('hex', 0, packet.offset));
}

for (const writer of [changes, takesAway, swaps]) {
  const odd = param(1, writer);
  serialize(many([r, r, r, odd, r, r, r, odd, r, r]));
}
// a getter gives another value to the same object; a number is no record
let seen = 0;
const got = { get value() { return ++seen; }, writer: P.writeInt8, byteLength: undefined, isNull: false };
serialize(many([got, got, got, got, got, got, got, got, got, got]));
