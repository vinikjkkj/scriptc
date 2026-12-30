'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
function field(x) {
  let n = 0;
  let w = Packet.prototype.wide;
  if (x !== 'none') w = function (z) { n += 1; this.out += z + n + x; };
  return { f: w, v: x };
}
module.exports = { field };
