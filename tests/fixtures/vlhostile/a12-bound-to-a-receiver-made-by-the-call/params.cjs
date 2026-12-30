'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
function tell(z) { this.n += 1; return z + this.n; }
function field(x) {
  let w = Packet.prototype.wide;
  const own = { n: 0 };
  const t = tell.bind(own);
  if (x !== 'none') w = function (z) { this.out += t(z); };
  return { f: w, v: x };
}
module.exports = { field };
