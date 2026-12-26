// A symbol-keyed property read through a parameter documented as a union of error classes (ws's receiverOnError).
'use strict';
const kS = Symbol('kS');
function mark(e, v) { e[kS] = v; return e; }
/** @param {(RangeError|Error)} err */
function read(err) { return err[kS]; }
console.log(read(mark(new RangeError('a'), 1002)), read(mark(new Error('b'), 1007)), read(new Error('c')));
