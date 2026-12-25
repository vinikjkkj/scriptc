'use strict';
const Types = require('./types.cjs');
const names = [];
for (const t in Types) names.push(t);
exports.name = function (v) {
  switch (v) {
    case Types.TINY:
      return 'TINY';
    case Types.SHORT:
      return 'SHORT';
    case Types.LONG:
      return 'LONG';
    case Types.INT24:
      return 'INT24';
    default:
      return '-';
  }
};
exports.del = function (k) {
  delete Types[k];
};
exports.set = function (k, v) {
  Types[k] = v;
};
