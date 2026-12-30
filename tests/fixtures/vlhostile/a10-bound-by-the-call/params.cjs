'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
const bag = new Packet();
function say(p, q) { bag.out += p + q; }
function field(x) {
  let w = Packet.prototype.wide;
  if (x !== 'none') w = say.bind(null, x);
  return { f: w, v: x };
}
module.exports = { field };
