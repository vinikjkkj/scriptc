function W() { this.len = 0 }
W.prototype.kind = function () { return 'w' }
let n
function configure(e) { n = e }
configure(W)
const x = new n()
console.log(x.kind(), x.len)
