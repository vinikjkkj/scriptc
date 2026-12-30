'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
function field(x) {
  let w = Packet.prototype.wide;
  if (x !== 'none') w = function (z) { this.out += z; };
  return { f: w, v: x };
}
module.exports = { field };
