// The CommonJS spelling: require("node:zlib") is the exports object, which carries the constants directly.
const zlib = require("node:zlib");

console.log(zlib.Z_NO_FLUSH, zlib.Z_SYNC_FLUSH, zlib.Z_DEFAULT_WINDOWBITS, zlib.constants.Z_BEST_COMPRESSION);
const options = { flush: zlib.Z_SYNC_FLUSH, windowBits: zlib.Z_DEFAULT_WINDOWBITS };
console.log(options.flush, options.windowBits);
