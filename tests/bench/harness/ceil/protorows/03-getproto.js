function P(a) { this.a = a }
P.prototype.get = function () { return this.a }
function C(a) { P.call(this, a) }
C.prototype = Object.create(P.prototype)
C.prototype.two = function () { return this.a * 2 }
const p = new P(1), c = new C(2)
console.log(Object.getPrototypeOf(p) === P.prototype, Object.getPrototypeOf(c) === C.prototype)
console.log(Object.getPrototypeOf(C.prototype) === P.prototype, P.prototype.isPrototypeOf(c), C.prototype.isPrototypeOf(p))
console.log(c.get(), c.two())
