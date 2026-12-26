// Blob bytes() is a Uint8Array and not a Buffer, also where the promise's value is read back as a typed array.
var Blob = require('buffer').Blob

/** @param {Uint8Array} u */
function typed(u) {
  console.log('typed', Buffer.isBuffer(u), u.length, u[0])
}

new Blob([new Uint8Array([104, 105])]).bytes().then(function (u) {
  console.log('untyped', Buffer.isBuffer(u), u instanceof Uint8Array)
  typed(u)
})
