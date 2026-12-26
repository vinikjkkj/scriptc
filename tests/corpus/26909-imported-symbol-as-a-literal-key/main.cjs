// An object literal keyed by a symbol imported from another module (ws's `{ [kForOnEventAttribute]: true }`).
'use strict';
const { kTag, kOther } = require('./keys.cjs');
function add(type, options) {
  return options;
}
let order = 0;
function step(name, v) {
  console.log(name, ++order);
  return v;
}
const a = add('a', { [kTag]: true });
console.log(a[kTag], a[kOther], Object.keys(a).length);
const b = add('b', { before: step('before', 1), [kOther]: step('value', 'v'), after: step('after', 3) });
console.log(b.before, b[kOther], b.after, Object.keys(b).join());
