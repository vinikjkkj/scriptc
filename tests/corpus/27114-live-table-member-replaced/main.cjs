// A CommonJS table export whose module replaces one entry inside an `if`: the
// requirer that destructured it sees the replacement, as Node does.
const { isBlob, isValidUTF8 } = require('./lib.cjs');
const m = require('./lib.cjs');
console.log(isBlob(1), isValidUTF8(Buffer.alloc(3)), isValidUTF8(Buffer.alloc(30)), m.isValidUTF8(Buffer.alloc(2)));
