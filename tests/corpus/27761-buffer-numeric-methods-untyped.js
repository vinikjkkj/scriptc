// Buffer numeric reads and writes on untyped receivers, repeated from the same call sites: a Buffer, one with an own method of the name, and
// objects that only look like one.
function write(b, v, at) {
  b.writeUInt8(v, at)
  b.writeInt8(-v, at + 1)
  return b.writeUInt16LE(v * 3, at + 2)
}
function read(b, at) {
  return [b.readUInt8(at), b.readInt8(at + 1), b.readUInt16LE(at + 2), b.readUIntBE(at, 2)].join(" ")
}
const plain = Buffer.alloc(16)
for (let i = 0; i < 4; i += 1) console.log(write(plain, i + 1, i * 4), read(plain, i * 4))
console.log(plain.toString("hex"))
const own = Buffer.alloc(8)
function patch(b) {
  b.writeInt8 = function (v, at) {
    return "own " + v + " " + at
  }
}
patch(own)
function i8(b, v, at) {
  return b.writeInt8(v, at)
}
function u8(b, v, at) {
  return b.writeUInt8(v, at)
}
for (let i = 0; i < 3; i += 1) {
  console.log(i8(own, 5, i), u8(own, 7, i), i8(plain, 5, i))
  write(own, 9, 0)
  console.log(own.toString("hex"), i8(plain, -1, 15), plain.readUInt8(15))
}
const fake = {
  writeUInt8(v, at) {
    return "fake u8 " + v + " " + at
  },
  writeInt8(v) {
    return "fake i8 " + v
  },
  writeUInt16LE() {
    return "fake u16"
  },
}
console.log(write(fake, 2, 0))
console.log(write(plain, 200 > 127 ? 100 : 1, 0), read(plain, 0))
for (const bad of ["3", null, undefined, true]) console.log(u8(plain, bad, 8), plain.readUInt8(8))
try {
  plain.writeUInt8(1, 99)
} catch (e) {
  console.log(e.name, e.code)
}
try {
  plain.writeUInt8(300, 0)
} catch (e) {
  console.log(e.name, e.code)
}
