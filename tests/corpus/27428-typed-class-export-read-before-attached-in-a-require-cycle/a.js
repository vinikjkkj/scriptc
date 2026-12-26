'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
const b_js_1 = require('./b.js');
b_js_1.probe("during");
class A {
  who() { return 'A'; }
}
exports.A = A;
b_js_1.probe("after");
