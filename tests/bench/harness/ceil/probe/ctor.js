function Box(v) { this.v = v }
Box.prototype.get = function () { return this.v }
function use(x) { return x.get() }
function proto(x) { return Object.getPrototypeOf(x) === Box.prototype }
var b = new Box(7)
console.log('call', String(use(b)), String(b.get()))
console.log('instanceof', b instanceof Box)
console.log('constructor', b.constructor === Box)
console.log('getPrototypeOf', Object.getPrototypeOf(b) === Box.prototype, proto(b))
console.log('keys', Object.keys(b).join(), 'get' in b, Object.hasOwn(b, 'get'))
b.z = 3
console.log('expando', String(b.z), JSON.stringify(Object.keys(b)))
