'use strict';
const a = require('./a.cjs');
function seen() {
  const names = [];
  for (const k in a) names.push(k);
  return names.join();
}
function probe(v) {
  switch (v) {
    case a.first:
      return 'first';
    case a.second:
      return 'second';
    default:
      return 'none';
  }
}
function early() {
  console.log('during', seen(), probe(1), probe(2), probe(undefined));
}
early();
exports.probe = probe;
