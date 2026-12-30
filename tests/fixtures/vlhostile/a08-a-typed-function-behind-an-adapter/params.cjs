'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
/** @param {number} n */
function num(n) { this.out += String(n) + ';'; }
function field(x) {
  let w = Packet.prototype.wide;
  if (x !== 'none') w = num;
  return { f: w, v: x === 'a' ? 1 : 2 };
}
module.exports = { field };
