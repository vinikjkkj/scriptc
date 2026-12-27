const cache = { a: 'cached', get() { return 'from-cache' } }
function P(a) { this.a = a; if (a === 0) return cache; if (a === 1) return 5 }
P.prototype.get = function () { return this.a }
const x = new P(0), y = new P(1), z = new P(2)
console.log(x === cache, x.get(), x instanceof P, y.get(), y instanceof P, z.get())
