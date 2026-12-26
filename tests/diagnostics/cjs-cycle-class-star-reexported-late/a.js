'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.late = late;
const c_1 = require('./c.js');
// The class as a bare value before c.js attaches it: Node holds undefined, which no test of the flag can put here.
function late() {
  const held = c_1.C;
  console.log(typeof held);
}
late();
