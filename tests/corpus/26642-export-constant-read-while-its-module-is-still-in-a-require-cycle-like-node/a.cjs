'use strict';
exports.first = 1;
exports.second = 0;
const b = require('./b.cjs');
exports.second = 2;
exports.check = function (v) {
  return b.probe(v);
};
