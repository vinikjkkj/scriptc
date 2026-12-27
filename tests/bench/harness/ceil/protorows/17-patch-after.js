function P(a) { this.a = a }
P.prototype.get = function () { return this.a }
function C(a) { P.call(this, a) }
;(C.prototype = Object.create(P.prototype)).constructor = C
const p = new P(1), c = new C(2)
console.log(p.get(), c.get())
P.prototype.get = function () { return this.a + 10 }
console.log(p.get(), c.get(), new C(3).get())
C.prototype.get = function () { return 'own ' + this.a }
console.log(p.get(), c.get())
delete C.prototype.get
console.log(c.get())
