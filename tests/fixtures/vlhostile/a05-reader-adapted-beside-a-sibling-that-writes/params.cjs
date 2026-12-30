'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
function field(x) {
  let n = x === 'a' ? 1 : 2;
  let w = Packet.prototype.wide;
  if (x !== 'none') w = function (z) { this.out += z + n + ';'; };
  return { f: w, g: function () { n += 1; this.out += '+'; }, v: x };
}
module.exports = { field };
