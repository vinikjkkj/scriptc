function P(a) { this.a = a }
P.prototype.get = function (d) { return this.a + (d || 0) }
P.prototype.alias = P.prototype.get
const p = new P(1), q = new P(2)
const g = p.get
console.log(p.get === q.get, p.get === P.prototype.get, p.alias === p.get, typeof g)
console.log(g.call(q, 1), p.get.apply(q, [2]), p.get.bind(q)(3), [1, 2].map(p.get.bind(p)).join())
try { g() } catch (e) { console.log('threw', e instanceof TypeError) }
