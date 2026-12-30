'use strict';
class Packet {
  constructor() { this.out = ''; }
  put(x) { this.out += '>' + x; }
  wide(x, n) { this.out += '<' + x + n; }
  wider(x, n, m) { this.out += '^' + x + n + m; }
}
module.exports = Packet;
