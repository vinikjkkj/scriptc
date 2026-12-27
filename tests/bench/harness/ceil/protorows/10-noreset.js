function P(a) { this.a = a }
P.prototype.get = function () { return this.a }
function C(a) { P.call(this, a); this.b = a * 2 }
C.prototype = Object.create(P.prototype)
C.prototype.both = function () { return this.get() + this.b }
const c = new C(4)
console.log(c.constructor === P, c.constructor === C, c.constructor.name, c instanceof C, c instanceof P, c.both())
console.log(Object.keys(C.prototype).join(), Object.keys(P.prototype).join())
