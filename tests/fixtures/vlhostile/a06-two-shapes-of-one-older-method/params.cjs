'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
function field(x) {
  let w = Packet.prototype.wide;
  let u = Packet.prototype.wider;
  if (x !== 'none') { w = Packet.prototype.put; u = Packet.prototype.put; }
  return { f: w, g: u, v: x };
}
module.exports = { field };
