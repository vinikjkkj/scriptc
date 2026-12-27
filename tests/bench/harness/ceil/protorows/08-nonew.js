'use strict'
function P(a) { if (!(this instanceof P)) return new P(a); this.a = a }
P.prototype.get = function () { return this.a }
console.log(P(1).get(), new P(2).get(), P(3) instanceof P)
function Q(a) { this.a = a }
Q.prototype.get = function () { return this.a }
try { Q(1) } catch (e) { console.log(e instanceof TypeError) }
const box = {}
Q.call(box, 9)
console.log(box.a, box instanceof Q, new Q(4).get())
