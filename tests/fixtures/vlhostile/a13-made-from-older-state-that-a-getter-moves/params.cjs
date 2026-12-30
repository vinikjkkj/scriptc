'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
let gen = 0;
const knob = { get on() { if (gen < 3) gen += 1; return gen; } };
function field(x) {
  const g = x === 'b' ? knob.on : 0;
  const seen = gen;
  let w = Packet.prototype.wide;
  if (x !== 'none') w = function (z) { this.out += z + seen + g; };
  return { f: w, v: x };
}
module.exports = { field };
