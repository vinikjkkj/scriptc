var n
var L = function () { this.len = 0 }
function u() { return function () { return (L.create = function () { return new n() })() } }
L._configure = function (e) { n = e; L.create = u() }
function W() { this.len = 7 }
W.prototype.kind = function () { return 'w' }
L._configure(W)
console.log(L.create().kind(), L.create().len)
