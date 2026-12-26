'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.C = void 0;
const user = require('./user.cjs');
user.probe('during');
class C {
  static make(x) { return 'made ' + x; }
  hi() { return 'hi'; }
}
exports.C = C;
class D {}
module.exports.D = D;
function f(x) { return 'f ' + x; }
exports.f = f;
user.probe('after');
