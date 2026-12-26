// util.types.isUint8Array destructured through the util and util/types spellings.
const {
  types: { isUint8Array }
} = require('util');
console.log(isUint8Array(Buffer.alloc(1)), isUint8Array(new Uint32Array(1)), isUint8Array('a'));
function f(x) { return isUint8Array(x) }
console.log(f(new Uint8Array(2)), f({}), f(new DataView(new ArrayBuffer(2))), f(new Int8Array(1)));
const typed = require('util/types');
console.log(typed.isUint8Array(Buffer.alloc(2)), typed.isUint8Array([1]));
