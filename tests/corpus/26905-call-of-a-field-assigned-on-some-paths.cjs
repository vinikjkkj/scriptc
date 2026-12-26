// A method call through a field the constructor assigns on some paths only (ws's `this._removeListeners`).
'use strict';
function make(x) {
  return function remove(by) { x.n += by === undefined ? 1 : by; return x.n; };
}
class S {
  constructor(o) {
    if (o) this._r = make(o);
    this._s = o;
  }
  close() {
    if (this._s) {
      console.log(this._r(), this._r(10));
      this._r = this._s = null;
    }
  }
  bare() {
    return this._r(console.log('argument evaluated'));
  }
}
const o = { n: 0 };
const s = new S(o);
s.close();
s.close();
for (const t of [s, new S()]) {
  try {
    t.bare();
  } catch (e) {
    console.log(e.constructor.name, e.message);
  }
}
console.log(o.n);
