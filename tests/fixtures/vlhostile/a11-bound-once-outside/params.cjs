'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
const bag = new Packet();
function say(p) { bag.out += p; }
const B = say.bind(null);
function field(x) {
  let w = Packet.prototype.wide;
  if (x !== 'none') w = B;
  return { f: w, v: x };
}
module.exports = { field };
