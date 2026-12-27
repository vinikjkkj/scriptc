function P(a) { this.a = a }
P.prototype.get = function () { return this.a }
function C(a) { P.call(this, a); this.b = [a] }
;(C.prototype = Object.create(P.prototype)).constructor = C
function D(a) { P.call(this, a) }
D.prototype = Object.create(P.prototype)
console.log(new P(1), new C(2), new D(3))
console.log([new C(4)], { k: new P('s') })
console.log(String(new P(1)), Object.prototype.toString.call(new C(1)))
