function P(a) { this.a = a }
P.prototype.get = function () { return this.a }
function C(a) { P.call(this, a) }
;(C.prototype = Object.create(P.prototype)).constructor = C
C.prototype.tag = function () { return 'c' }
function use(x) { return x.get() + (x.tag ? x.tag() : '') }
const list = [new P(1), new C(2)]
const map = new Map([['k', list[1]]])
const bag = { it: list[0] }
console.log(list.map(use).join(), use(map.get('k')), use(bag.it), bag.it === list[0], map.get('k') === list[1])
console.log(map.get('k') instanceof C, bag.it instanceof P, Object.getPrototypeOf(list[1]) === C.prototype)
Promise.resolve(list[1]).then((v) => console.log(v === list[1], v.get(), v.tag()))
