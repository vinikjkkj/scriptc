'use strict'
// buf.utf8Slice(start, end) and its siblings on a receiver the compiler cannot type: every encoding, the missing-argument forms,
// an own property that shadows the method, and toString with each spelling of an encoding.
const hold = [Buffer.from('h\u00e9llo \u{1f600} world, 0123456789'), 1]
const buf = hold[0]
function forms(label, call) {
  console.log(label, JSON.stringify([call(0, 9), call(2), call(), call(5, 5), call(0, buf.length), call(1.7, 8.2), call('2', '7')]))
}
function all(b) {
  forms('asciiSlice', (...a) => b.asciiSlice(...a))
  forms('base64Slice', (...a) => b.base64Slice(...a))
  forms('base64urlSlice', (...a) => b.base64urlSlice(...a))
  forms('latin1Slice', (...a) => b.latin1Slice(...a))
  forms('hexSlice', (...a) => b.hexSlice(...a))
  forms('ucs2Slice', (...a) => b.ucs2Slice(...a))
  forms('utf8Slice', (...a) => b.utf8Slice(...a))
}
all(hold[0])
function direct(b) {
  return [b.utf8Slice(0, 6), b.latin1Slice(0, 6), b.asciiSlice(0, 6), b.hexSlice(0, 4), b.base64Slice(0, 7), b.base64urlSlice(0, 7), b.ucs2Slice(0, 8)]
}
console.log(JSON.stringify(direct(hold[0])))
function text(b, e) {
  return b.toString(e, 1, 10)
}
for (const enc of ['utf8', 'utf-8', 'UTF8', 'hex', 'base64', 'base64url', 'latin1', 'binary', 'ascii', 'utf16le', 'ucs2', 'ucs-2', 'utf-16le']) {
  console.log(enc, JSON.stringify(text(hold[0], enc)))
}
try {
  text(hold[0], 'nope')
} catch (err) {
  console.log(err.code, err.message)
}
function patched(b) {
  b.utf8Slice = function (a, z) { return 'own ' + a + ' ' + z }
  return b.utf8Slice(0, 1)
}
console.log(patched(Buffer.from('abc')))
