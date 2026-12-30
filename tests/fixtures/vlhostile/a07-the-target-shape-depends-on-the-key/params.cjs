'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
function field(x) {
  let w = Packet.prototype.wide;
  let u = Packet.prototype.wider;
  if (x === 'a') w = Packet.prototype.put; else u = Packet.prototype.put;
  return { f: x === 'a' ? w : u, v: x };
}
module.exports = { field };
