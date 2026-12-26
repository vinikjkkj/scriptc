// The JavaScript form, as bson builds its namespace object.
'use strict';
const one = 1;
var ns = Object.freeze({ __proto__: null, one: one, two: 2 });
console.log(Object.keys(ns).join(), Object.getPrototypeOf(ns) === null, ns.two);
const p = Object.freeze({ __proto__: null, f: function () { return 3; } });
console.log(Object.keys(p).join(), p.f());
