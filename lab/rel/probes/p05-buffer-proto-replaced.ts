const b = Buffer.alloc(2);
(Buffer.prototype as any).writeUInt8 = function (): number {
  return 99;
};
console.log(b.writeUInt8(5, 0), b[0]);
