// x.buffer as a value: the ArrayBuffer behind a Buffer or typed array, its
// byteLength, slice() copies and the views built back over it.
/**
 * @param {Buffer} buf
 */
function toArrayBuffer(buf) {
  if (buf.length === buf.buffer.byteLength) {
    return buf.buffer;
  }
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
}

const owner = Buffer.alloc(8);
for (let i = 0; i < 8; i++) owner[i] = i + 1;
const all = new Uint8Array(new ArrayBuffer(8));
all.set([9, 8, 7, 6, 5, 4, 3, 2]);

const whole = toArrayBuffer(all);
console.log(whole.byteLength, whole === all.buffer, all.buffer === all.buffer);
new Uint8Array(whole)[0] = 100;
console.log(all[0]);

const part = toArrayBuffer(all.subarray(2, 6));
console.log(part.byteLength, part === all.buffer, Array.from(new Uint8Array(part)));
new Uint8Array(part)[0] = 50;
console.log(all[2]);

const u32 = new Uint32Array([1, 2]);
console.log(u32.buffer.byteLength, u32.buffer.slice(4).byteLength, new Uint8Array(u32.buffer)[0]);

const out = toArrayBuffer(owner.subarray(1, 4));
console.log(out instanceof ArrayBuffer, out.byteLength, Buffer.from(out).toString('hex'));
