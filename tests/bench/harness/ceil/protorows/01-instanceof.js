function P(a) { this.a = a }
P.prototype.get = function () { return this.a }
function C(a, b) { P.call(this, a); this.b = b }
;(C.prototype = Object.create(P.prototype)).constructor = C
C.prototype.sum = function () { return this.a + this.b }
const p = new P(1), c = new C(2, 3)
console.log(p instanceof P, p instanceof C, c instanceof C, c instanceof P, c instanceof Object)
console.log(p.get(), c.get(), c.sum())
function probe(x) { return [x instanceof P, x instanceof C].join() }
console.log(probe(p), probe(c), probe({ a: 1 }), probe(null))
