"use strict";
class W {
    constructor() { this.out = []; }
    /**
     * @param value { String } The text
     * @param arg2 { Number | String } offset or encoding
     * @param encoding { String } encoding
     */
    writeString(value, arg2, encoding) {
        return this._handle(value, false, arg2, encoding);
    }
    /**
     * @param value { String }
     * @param isInsert { Boolean }
     * @param arg3 { Number | String }
     * @param encoding { String }
     */
    _handle(value, isInsert, arg3, encoding) {
        let offset = -1;
        let enc = 'utf8';
        if (typeof arg3 === 'number') offset = arg3;
        else if (typeof arg3 === 'string') enc = arg3;
        if (typeof encoding === 'string') enc = encoding;
        this.out.push(`${value}:${offset}:${enc}:${isInsert}`);
        return this;
    }
}
function go() {
    const w = new W();
    w.writeString("a");
    w.writeString("b", 3);
    w.writeString("c", "hex").writeString("d", 4, "ascii");
    console.log(w.out.join(" "));
}
exports.go = go;
