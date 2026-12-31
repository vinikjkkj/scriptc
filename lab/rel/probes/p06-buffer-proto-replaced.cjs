const b = Buffer.alloc(2);
Buffer.prototype.writeUInt8 = function () { return 99; };
console.log(b.writeUInt8(5, 0), b[0]);
