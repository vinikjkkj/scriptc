"use strict";
const lib_1 = require("./lib.cjs");
/** @param {{command: string, code: Buffer}} o */
function f(o) {
    console.log(lib_1.Command[o.command]);
    console.log(`x - (${lib_1.Reply[o.code[0]]})`);
    if (!lib_1.Command[o.command]) console.log("unknown");
}
exports.f = f;
/** @param {{command: string}} o */
function g(o) {
    const buff = Buffer.alloc(3);
    buff.writeUInt8(lib_1.Command[o.command], 0);
    buff.writeUInt8(lib_1.Reply.Granted, 1);
    const v = lib_1.Command[o.command];
    console.log(buff[0], buff[1], typeof v, v === 2);
}
exports.g = g;
