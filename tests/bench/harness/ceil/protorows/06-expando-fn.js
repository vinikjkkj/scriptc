function P(a) { this.a = a }
P.prototype.get = function () { return this.a }
P.create = function (a) { return new P(a) }
P.alloc = P.create
P.count = 3
function add(o, k, v) { o[k] = v }
add(P, 'dyn', 'd')
console.log(P.create(1).get(), P.alloc(2).get(), P.count, P.dyn, Object.keys(P).join())
P.create = function (a) { return new P(a * 10) }
console.log(P.create(1).get(), P.alloc(1).get(), P.length, P.name, typeof P.prototype.get)
