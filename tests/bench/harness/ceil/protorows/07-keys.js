function P(a) { this.b = a; this.a = a + 1 }
P.prototype.get = function () { return this.a }
function C(a) { P.call(this, a); this.c = 3 }
;(C.prototype = Object.create(P.prototype)).constructor = C
C.prototype.more = function () { return 1 }
const c = new C(1)
console.log(Object.keys(c).join(), JSON.stringify(c), JSON.stringify([new P(5)]))
const seen = []
for (const k in c) seen.push(k)
console.log(seen.join())
console.log(c.hasOwnProperty('a'), c.hasOwnProperty('get'), Object.hasOwn(c, 'c'), 'get' in c, 'more' in c, 'nope' in c)
console.log(Object.values(c).join(), Object.entries(c).join(';'), JSON.stringify({ ...c }), JSON.stringify(Object.assign({}, c)))
