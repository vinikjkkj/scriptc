"use strict";
var out = {};
function Op(fn, len, val) { this.fn = fn; this.len = len; this.next = void 0; this.val = val }
function noop() {}
function Msg() { this.list = [] }
Msg.prototype.a = null; Msg.prototype.b = null; Msg.prototype.c = null; Msg.prototype.d = null; Msg.prototype.e = null; Msg.prototype.f = null
function oneOfGetter(names) { var m = {}; for (var i = 0; i < names.length; ++i) m[names[i]] = 1; return function () { for (var k = Object.keys(this), i = k.length - 1; i > -1; --i) if (1 === m[k[i]] && void 0 !== this[k[i]] && null !== this[k[i]]) return k[i] } }
function oneOfSetter(names) { return function (name) { for (var i = 0; i < names.length; ++i) names[i] !== name && delete this[names[i]] } }
var t
Object.defineProperty(Msg.prototype, "_a", { get: oneOfGetter(t = ["a"]), set: oneOfSetter(t) })
out.opNew = function (n) { var head = new Op(noop, 0, 0), tail = head, s = 0; for (var i = 0; i < n; ++i) { tail = tail.next = new Op(noop, 1, i); s += tail.len; if ((i & 63) === 63) head = tail = new Op(noop, 0, 0) } return s }
out.msgNew = function (n) { var s = 0; for (var i = 0; i < n; ++i) { var m = new Msg(); s += m.list.length } return s }
out.fieldWrite = function (n) { var s = 0, m; for (var i = 0; i < n; ++i) { if ((i & 7) === 0) m = new Msg(); m.a = i; m.b = i; s += m.b } return s }
out.oneof = function (n) { var m = new Msg(), s = 0; for (var i = 0; i < n; ++i) { m._a = "a"; s++ } return s }
out.hasOwn = function (n) { var m = new Msg(); m.a = 1; var s = 0; for (var i = 0; i < n; ++i) { null != m.a && Object.hasOwnProperty.call(m, "a") && s++; null != m.f && Object.hasOwnProperty.call(m, "f") && s++ } return s }
out.method = function (n) { var w = new W(), s = 0; for (var i = 0; i < n; ++i) s += w.u(1).len; return s }
function W() { this.len = 0 }
W.prototype.u = function (v) { this.len += v; return this }
module.exports = out
