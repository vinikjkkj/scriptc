// A method call through a field the constructor assigns on some paths only (ws's `this._removeListeners`).
'use strict';
function make(x) { return function f() { x.n++; }; }
class S {
  constructor(o) { if (o) { this._r = make(o); } this._s = o; }
  close() { if (this._s) { this._r(); this._r = this._s = null; } }
  bare() { this._r(); }
}
const o = { n: 0 };
const s = new S(o);
s.close();
s.close();
new S().close();
try {
  s.bare();
} catch (e) {
  console.log(e.constructor.name, e.message);
}
console.log(o.n, s._r);
