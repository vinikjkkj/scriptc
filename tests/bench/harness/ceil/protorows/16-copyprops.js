function M(props) { if (props) for (let ks = Object.keys(props), i = 0; i < ks.length; ++i) if (props[ks[i]] != null) this[ks[i]] = props[ks[i]] }
M.prototype.id = 0
M.prototype.name = ''
M.prototype.show = function () { return this.id + '|' + this.name }
M.create = function (p) { return new M(p) }
const a = M.create({ id: 7, name: 'n', other: true }), b = M.create()
console.log(a.show(), b.show(), Object.keys(a).join(), Object.keys(b).join(), JSON.stringify(a), a instanceof M)
