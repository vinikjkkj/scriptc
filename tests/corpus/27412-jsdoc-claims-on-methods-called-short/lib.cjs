"use strict";
class W {
    constructor() { this._buff = Buffer.alloc(8); this._off = 0; }
    /**
     * @param value { Number } The value
     * @param offset { Number } The offset (optional)
     * @return this
     */
    writeUInt8(value, offset) {
        return this._write(value, offset);
    }
    /**
     * @param value { Number } The value
     * @param offset { Number } The offset (optional)
     */
    _write(value, offset) {
        const at = typeof offset === 'number' ? offset : this._off;
        this._buff.writeUInt8(value, at);
        if (typeof offset !== 'number') this._off += 1;
        return this;
    }
    /** @param {string} [enc] */
    hex(enc) { return this._buff.toString(enc || 'hex'); }
}
function make() {
    const w = new W();
    w.writeUInt8(1);
    w.writeUInt8(2, 5);
    w.writeUInt8(3).writeUInt8(4);
    console.log(w.hex(), w._off);
}
exports.make = make;

class Reader {
    constructor() { this._buff = Buffer.from([1, 2, 3, 4]); this._o = 0; }
    readU8() { return this._read(Buffer.prototype.readUInt8, 1); }
    readU16() { return this._read(Buffer.prototype.readUInt16BE, 2); }
    /**
     * @param func {Function} The function to read with
     * @param n { Number } bytes
     * @param offset { Number } offset
     */
    _read(func, n, offset) {
        const value = func.call(this._buff, typeof offset === 'number' ? offset : this._o);
        this._o += n;
        return value;
    }
}
function read() {
    const r = new Reader();
    console.log(r.readU8(), r.readU16(), r.readU8(), r._o);
}
exports.read = read;
