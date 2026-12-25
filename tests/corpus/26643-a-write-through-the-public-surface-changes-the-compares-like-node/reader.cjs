'use strict';
const Types = require('./types.cjs');
const names = [];
for (const t in Types) names[Types[t]] = t;
exports.read = function (v) {
  switch (v) {
    case Types.TINY:
      return 'tiny';
    case Types.SHORT:
      return 'short';
    default:
      return 'other';
  }
};
exports.publish = function (user) {
  user(Types);
};
