function P(a) { this.a = a }
P.prototype.get = function () { return this.a }
function C(a) { P.call(this, a) }
;(C.prototype = Object.create(P.prototype)).constructor = C
const p = new P(1), c = new C(2)
console.log(p.constructor === P, c.constructor === C, c.constructor === P)
console.log(p.constructor.name, c.constructor.name)
function again(x) { return new x.constructor(x.get() + 10).get() }
console.log(again(p), again(c))
console.log(P.prototype.constructor === P, C.prototype.constructor === C)
