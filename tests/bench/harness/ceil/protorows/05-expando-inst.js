function P(a) { this.a = a }
P.prototype.get = function () { return this.a }
const p = new P(1), q = new P(2)
p.extra = 'x'
console.log(p.extra, q.extra, 'extra' in p, 'extra' in q, Object.keys(p).join(), Object.keys(q).join())
p.get = function () { return 42 }
console.log(p.get(), q.get(), Object.keys(p).join())
delete p.get
console.log(p.get(), delete p.extra, Object.keys(p).join())
function add(o, k, v) { o[k] = v }
add(q, 'z', 5); add(q, 'a', 'str')
console.log(q.z, q.a, q.get(), JSON.stringify(q))
