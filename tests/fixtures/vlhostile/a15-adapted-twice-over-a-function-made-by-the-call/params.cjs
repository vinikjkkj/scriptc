'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
function field(x) {
  let n = 0;
  const base = function (z) { n += 1; this.out += z + n; };
  let w = Packet.prototype.wide;
  if (x !== 'none') w = base;
  let u = Packet.prototype.wider;
  if (x !== 'none') u = w;
  let t = Packet.prototype.put;
  if (x !== 'none') t = u;
  return { f: t, v: x };
}
module.exports = { field };
