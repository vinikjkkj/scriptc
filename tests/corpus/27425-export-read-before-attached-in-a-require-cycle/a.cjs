'use strict';
const b = require('./b.cjs');
b.probe();
b.pass();
exports.f = function () { return 1; };
function g(x) { return (x ?? 1) + 1; }
exports.g = g;
exports.k = 4;
exports.s = 'str';
exports.o = { n: 1 };
exports.default = g;
b.probe();
