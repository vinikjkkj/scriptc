function A() { this.k = 'a' }
A.prototype.who = function () { return 'A:' + this.k }
function B() { this.k = 'b' }
B.prototype.who = function () { return 'B:' + this.k }
const P = process.argv.length > 99 ? A : B
function C() { P.call(this) }
;(C.prototype = Object.create(P.prototype)).constructor = C
const c = new C()
console.log(c.who(), c instanceof A, c instanceof B, c instanceof C)
