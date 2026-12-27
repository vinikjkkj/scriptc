function P() { this.x = 1 }
P.prototype.m = function () { return this.x }
function C() { P.call(this); this.y = 2 }
C.prototype = Object.create(P.prototype)
C.prototype.n = function () { return this.y }
const c = new C()
const seen = []
for (const k in c) seen.push(k)
console.log(seen.join(), Object.keys(c).join(), JSON.stringify(c), 'm' in c, c.hasOwnProperty('m'))
