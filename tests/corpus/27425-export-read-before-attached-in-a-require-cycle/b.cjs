'use strict';
const a = require('./a.cjs');
exports.probe = probe;
exports.pass = pass;
function probe() {
  console.log(typeof a.f, typeof a.g, a.k, a.s, a.o, typeof a.default, a.g === a.default);
  try { console.log(a.g(2), a.f(), a.default(5)); } catch (e) { console.log(e.name, e.message); }
  try { console.log(a.o.n); } catch (e) { console.log(e.name, e.message); }
}
function pass() {
  const later = () => a.k + 1;
  setTimeout(() => console.log(later(), a.f(), a.s.length), 0);
}
