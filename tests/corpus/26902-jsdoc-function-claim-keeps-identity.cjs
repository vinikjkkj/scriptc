// A function passed through a JSDoc {Function} parameter stays the same value: identity tests answer as Node's.
'use strict';
/** @param {Function} h */
function box(h) { const o = {}; o.k = h; return o; }
const g = (v) => v;
const a = box(g), arr = [g];
/** @param {Function} x  @param {Function} y */
function same(x, y) { return x === y; }
console.log(a.k === g, same(g, g), same(arr[0], g), same(a.k, g));
const o2 = {};
o2.listen = /** @param {Function} h */ function (h) { return h === g; };
console.log(o2.listen(g));
const m = { is(h) { return h === g; } };
const o3 = { is: m.is };
console.log(o3.is(g));
