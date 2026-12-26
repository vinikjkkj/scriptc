'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.late = late;
const c_1 = require('./c.js');
// Node: undefined here, the class statement of c.js has not run.
function late() {
  console.log(typeof c_1.C);
}
late();
