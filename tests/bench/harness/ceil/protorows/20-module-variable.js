function W() { this.len = 0 }
W.prototype.kind = function () { return 'w' }
function B() { W.call(this) }
;(B.prototype = Object.create(W.prototype)).constructor = B
B.prototype.kind = function () { return 'b' }
let n
function configure(e) { n = e; W.create = function () { return new n() } }
configure(W)
const x = W.create()
configure(B)
const y = W.create()
console.log(x.kind(), y.kind(), x instanceof B, y instanceof B, y instanceof W, x.constructor === W, y.constructor === B)
