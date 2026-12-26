"use strict";
function show(x) { console.log(typeof x === "bigint" ? x + "n" : String(x)); }
const b = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
show(Buffer.prototype.readInt8.call(b, 1));
show(Buffer.prototype.readUInt32BE.apply(b, [2]));
const r = Buffer.prototype.readUInt16LE.bind(b);
show(r(0));
const p = Buffer.prototype;
show(p.readInt16BE.call(b, 4));
const m = b.readUInt8;
show(m.call(b, 3));
/** @param {(o: number) => any} func */
function run(func, buf, off) { return func.call(buf, off); }
show(run(Buffer.prototype.readBigInt64BE, b, 0));
show(run(Buffer.prototype.readDoubleLE, b, 4));
const w = Buffer.alloc(8);
show(Buffer.prototype.writeUInt16BE.call(w, 513, 2));
Buffer.prototype.writeFloatLE.apply(w, [1.5, 4]);
show(w.toString("hex"));
show(Buffer.prototype.toString.call(b, "base64"));
try { Buffer.prototype.readUInt32BE.call(b, 100); } catch (e) { console.log(e.name, e.code, e.message); }
try { Buffer.prototype.writeUInt8.call(w, 300, 0); } catch (e) { console.log(e.name, e.code, e.message); }
const wr = b.writeUInt8;
const w2 = Buffer.alloc(2);
show(wr.call(w2, 7, 1));
show(w2.toString("hex"));
show(b.readUInt8 === Buffer.prototype.readUInt8);
const bound = b.readUInt16BE.bind(b);
show(bound(1));
show(b.readInt32LE.apply(b, [0]));
show(Buffer.prototype.readUInt8.bind(b)(2));
show(Buffer.prototype.toString.call(b, "hex", 0, 3));
