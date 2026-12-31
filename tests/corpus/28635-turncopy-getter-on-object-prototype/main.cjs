// One turn copied when A[i] === A[i-P], row 28635: a getter for an absent member put on Object.prototype between two activations runs on every turn.
'use strict';
const Packet = require('./writers.cjs');

const P = new Packet(Buffer.alloc(0));

const whole = { type: 3, value: 7, writer: P.writeInt32 };
const real = { type: 5, value: 2.5, writer: P.writeDouble };

const all = [];
for (let i = 0; i < 40; i++) all.push(whole, real);

// mysql2's first loop: `unsigned` is a member neither record has
function toPacket(allParams) {
  const packet = new Packet(Buffer.alloc(600));
  for (let i = 0; i < allParams.length; i++) {
    const parameter = allParams[i];
    packet.writeInt8(parameter.type);
    packet.writeInt8(parameter.unsigned ? 0x80 : 0);
  }
  return packet;
}

function show(label) {
  const packet = toPacket(all);
  console.log(label, packet.offset, packet.buffer.toString('hex'));
}

show('before');
let reads = 0;
Object.defineProperty(Object.prototype, 'unsigned', { get() { return reads++ % 3 === 0; }, configurable: true });
show('getter');
show('again');
console.log(reads);
