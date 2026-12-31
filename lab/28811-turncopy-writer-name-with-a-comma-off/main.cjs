// The turn copy's shape check reads the members a turn reads. A writer held under a name with a comma, inherited from a getter
// on Object.prototype, has to be read each turn: the element's own members "w" and "x" are not that member.
'use strict';
const Packet = require('./writers.cjs');

function packetOf(size) {
  return new Packet(Buffer.alloc(size));
}

const P = packetOf(0);

function repeat(times, period) {
  const all = [];
  for (let i = 0; i < times; i++) {
    for (let j = 0; j < period.length; j++) all.push(period[j]);
  }
  return all;
}

let turns = 0;
function serialize(packet, allParams) {
  for (let i = 0; i < allParams.length; i++) {
    const parameter = allParams[i];
    turns++;
    parameter['w,x'].call(packet, parameter.value);
  }
  return packet;
}

let asked = 0;
Object.defineProperty(Object.prototype, 'w,x', {
  configurable: true,
  get() {
    asked++;
    return P.writeInt8;
  },
});
const one = { value: 1, w: P.writeInt8, x: P.writeInt8 };
const two = { value: 2, w: P.writeInt8, x: P.writeInt8 };
const all = repeat(30, [one, two]);
for (let r = 0; r < 3; r++) {
  asked = 0;
  const p = serialize(packetOf(600), all);
  console.log('comma', p.offset, p.buffer.toString('hex'), asked);
}
