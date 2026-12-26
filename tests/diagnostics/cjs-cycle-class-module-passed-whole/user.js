// The module object of a require cycle passed on whole: the reader of its class export is out of sight.
'use strict';
const dep_1 = require('./main.js');
function use(m) {
  return typeof m.C;
}
exports.probe = function (l) {
  console.log(l, use(dep_1));
};
