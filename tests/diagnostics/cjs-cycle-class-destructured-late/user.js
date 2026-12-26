// The class destructured out of a require cycle from a function that runs before main.js attaches it: Node holds undefined in the copy.
'use strict';
const dep_1 = require('./main.js');
exports.probe = function (l) {
  const { C } = dep_1;
  console.log(l, typeof C);
};
