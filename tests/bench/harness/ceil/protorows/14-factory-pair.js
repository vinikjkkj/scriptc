function W() { this.len = 0; this.parts = [] }
W.prototype.put = function (v) { this.parts.push(v); this.len += v.length; return this }
W.prototype.kind = function () { return 'plain' }
function B() { W.call(this) }
;(B.prototype = Object.create(W.prototype)).constructor = B
B.prototype.kind = function () { return 'buffer' }
W.create = function () { return typeof Buffer === 'function' ? new B() : new W() }
const w = W.create().put('ab').put('cde')
console.log(w.kind(), w.len, w.parts.join(), w instanceof B, w instanceof W, w.constructor === B)
