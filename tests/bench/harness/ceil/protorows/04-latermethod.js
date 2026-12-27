function P(a) { this.a = a }
P.prototype.get = function () { return this.a }
function C(a) { P.call(this, a) }
;(C.prototype = Object.create(P.prototype)).constructor = C
const p = new P(1), c = new C(2)
console.log(p.get(), c.get(), typeof p.later, typeof c.later)
P.prototype.later = function () { return this.a + 100 }
console.log(p.later(), c.later())
P.prototype.get = function () { return -this.a }
console.log(p.get(), c.get())
C.prototype.get = function () { return this.a * 7 }
console.log(p.get(), c.get())
