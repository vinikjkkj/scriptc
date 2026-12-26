'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.C = void 0;
const user = require('./user.cjs');
user.probe('during');
class C {}
exports.C = C;
function f(x) { return 'f ' + x; }
exports.f = f;
function g() { return { x: 'gx' }; }
exports.g = g;
user.probe('after');
