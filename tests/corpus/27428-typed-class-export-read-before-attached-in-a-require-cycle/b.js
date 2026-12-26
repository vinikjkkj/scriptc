'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.probe = probe;
const a_js_1 = require('./a.js');
function probe(label) {
  try {
    console.log(label, new a_js_1.A().who(), typeof a_js_1.A);
  } catch (e) {
    console.log(label, e.name, e.message);
  }
}
