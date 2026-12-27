function inc(v) { return v + 1 }
function Op(fn, v) { this.fn = fn; this.val = v; this.next = undefined }
function VarintOp(v) { this.val = v; this.next = undefined }
VarintOp.prototype = Object.create(Op.prototype)
VarintOp.prototype.fn = function (v) { return v * 2 }
function run(head) { let out = ''; for (let n = head; n; n = n.next) out += n.fn(n.val) + ';'; return out }
const a = new Op(inc, 1), b = new VarintOp(5)
a.next = b
console.log(run(a))
console.log(Object.keys(a).join(), Object.keys(b).join(), Object.prototype.hasOwnProperty.call(a, 'fn'), Object.prototype.hasOwnProperty.call(b, 'fn'))
console.log(b instanceof Op, b instanceof VarintOp, a instanceof VarintOp)
