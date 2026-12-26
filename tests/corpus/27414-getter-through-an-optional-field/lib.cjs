"use strict";
class RB {
    constructor(size = 16) { this.buffer = Buffer.allocUnsafe(size); this.offset = 0; }
    get length() { return this.offset; }
    append(data) { data.copy(this.buffer, this.offset); this.offset += data.length; return this.offset; }
}
class C {
    constructor() { this.n = 1; }
    open() { this.rb = new RB(); }
    check() { if (this.rb.length > 0) return "data"; return "empty " + this.rb.length; }
    feed(d) { this.rb.append(d); }
}
function go() {
    const c = new C();
    c.open();
    console.log(c.check());
    c.feed(Buffer.from("ab"));
    console.log(c.check());
}
exports.go = go;

class Sub extends RB {
    get length() { return this.offset + 100; }
}
class D {
    constructor() { this.last = null; }
    use(k) { this.box = k ? new Sub() : new RB(); this.last = this.box; }
    size() { return this.box.length; }
    lastSize() { return this.last.length; }
}
function more() {
    const d = new D();
    for (const read of [() => d.size(), () => d.lastSize()]) {
        try {
            console.log(read());
        } catch (e) {
            console.log(e.constructor.name, e.message);
        }
    }
    d.use(false);
    console.log(d.size(), d.lastSize());
    d.use(true);
    console.log(d.size(), d.lastSize());
}
exports.more = more;
