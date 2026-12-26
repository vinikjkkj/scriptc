// Symbol-keyed properties on a net.Socket and on an Error, written and read through typed and untyped values alike.
'use strict';
const net = require('net');
const kTag = Symbol('kTag');
const kOther = Symbol('kOther');
function put(o, v) { o[kTag] = v; }
function get(o) { return o[kTag]; }
const s = new net.Socket();
console.log(get(s));
put(s, { n: 1 });
console.log(get(s).n, s[kTag].n, s[kOther]);
s[kOther] = 'typed';
console.log(get(s).n, s[kOther]);
s[kTag] = undefined;
console.log(get(s), s[kOther]);
const e = new Error('x');
put(e, 'on the error');
console.log(get(e), e.message);
function mark(err) { err[kOther] = 1002; return err; }
mark(e);
/** @param {Error} err */
function read(err) { return [err[kOther], err[kTag]].join(); }
console.log(read(e));
