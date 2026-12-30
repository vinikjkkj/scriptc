'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
let count = 0;
const shared = function (z) { count += 1; this.out += z + count; };
function field(x) {
  let w = Packet.prototype.wide;
  if (x !== 'none') w = shared;
  return { f: w, v: x };
}
module.exports = { field };
