// A symbol-keyed property on a value typed as an Error: the C backend spelled its table field with the IR's name.
'use strict';
const kStatus = Symbol('status');
const e = new RangeError('bad');
e[kStatus] = 1002;
console.log(e[kStatus], e.message);
