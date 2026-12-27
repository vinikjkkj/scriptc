function P(a) { this.a = a; this.n = 0 }
P.prototype.push = function (v) { this.n += v; return this }
P.prototype.done = function () { return this.a + ':' + this.n }
function C() { P.call(this, 'child') }
;(C.prototype = Object.create(P.prototype)).constructor = C
C.prototype.push = function (v) { return P.prototype.push.call(this, v * 2) }
function make(f) { return f ? new C() : new P('base') }
for (const f of [true, false, true]) console.log(make(f).push(1).push(2).done())
