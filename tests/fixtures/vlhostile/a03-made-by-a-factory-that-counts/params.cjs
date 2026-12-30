'use strict';
const Packet = require('./packet.cjs');
function writeText(x) { this.out += '<' + x; }
function counter(n) { return function (by) { n += 1; this.out += by + n + ';'; }; }
function field(x) {
  let w = Packet.prototype.wide;
  if (x !== 'none') w = counter(x === 'a' ? 10 : 20);
  return { f: w, v: x };
}
module.exports = { field };
