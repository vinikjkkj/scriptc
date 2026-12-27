function P() { this.x = 1 }
P.prototype.m = function () { return 'proto ' + this.x }
function C() { P.call(this) }
;(C.prototype = Object.create(P.prototype)).constructor = C
const a = new C(), b = new C()
a.m = function () { return 'own ' + this.x }
function call(o) { return o.m() }
console.log(call(a), call(b), Object.keys(a).join(), Object.keys(b).join(), a.m === P.prototype.m, b.m === P.prototype.m)
