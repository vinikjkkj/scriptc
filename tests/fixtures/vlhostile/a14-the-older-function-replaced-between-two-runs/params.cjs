'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
let cur = function (z) { this.out += 'one' + z; };
function field(x) {
  if (x === 'swap') { cur = function (z) { this.out += 'two' + z; }; }
  let w = Packet.prototype.wide;
  if (x !== 'none') w = cur;
  return { f: w, v: x };
}
module.exports = { field };
