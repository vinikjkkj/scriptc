// writeBig(U)Int64 with a number: Node checks the value's range, then the offset, and only then refuses to mix the types.
function show(label, size, f) {
  const buf = Buffer.alloc(size);
  try {
    console.log(label, "ret", f(buf), buf.toString("hex"));
  } catch (e) {
    console.log(label, e.name, e.code, e.message, buf.toString("hex"));
  }
}
const call = (fn, b, value, offset) => fn.call(b, value, offset);
const writers = [Buffer.prototype.writeBigInt64LE, Buffer.prototype.writeBigInt64BE, Buffer.prototype.writeBigUInt64LE, Buffer.prototype.writeBigUInt64BE];
const cases = [[1, 0], [1, 1], [1, 9], [1, -1], [1, 1.5], [-1, 9], [18446744073709552000, 0], [-18446744073709552000, 9]];
for (let w = 0; w < writers.length; w++) {
  for (const c of cases) show(w + " " + c[0] + " at " + c[1], 8, (b) => call(writers[w], b, c[0], c[1]));
  show(w + " short", 4, (b) => call(writers[w], b, 1, 0));
  show(w + " bigint past the end", 8, (b) => call(writers[w], b, 1n, 1));
  show(w + " bigint", 8, (b) => call(writers[w], b, 1n, 0));
}
show("direct", 8, (b) => b.writeBigInt64LE(1, 2));
