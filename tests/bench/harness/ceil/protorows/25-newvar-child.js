function P() { this.len = 0 }
P.prototype.kind = function () { return 'p' }
function B() { P.call(this); this.len = 2 }
;(B.prototype = Object.create(P.prototype)).constructor = B
B.prototype.kind = function () { return 'b' }
var n
function configure(e) { n = e }
configure(B)
var x = new n()
console.log(x.kind(), x.len)
