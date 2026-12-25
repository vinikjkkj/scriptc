// node:zlib's constants, read directly off the module and through zlib.constants.
import { constants } from "node:zlib";
import defaults from "node:zlib";

console.log(defaults.Z_NO_FLUSH, defaults.Z_SYNC_FLUSH, defaults.Z_FINISH, defaults.Z_DEFAULT_COMPRESSION);
console.log(defaults.Z_DEFAULT_WINDOWBITS, defaults.Z_MIN_WINDOWBITS, defaults.Z_MAX_WINDOWBITS, defaults.Z_BEST_SPEED);
console.log(defaults.constants.Z_SYNC_FLUSH, constants.Z_DEFAULT_MEMLEVEL, constants.BROTLI_PARAM_QUALITY, constants.BROTLI_OPERATION_FLUSH);

function windowBits(requested: number | undefined): number {
  return requested === undefined ? defaults.Z_DEFAULT_WINDOWBITS : requested;
}
console.log(windowBits(undefined), windowBits(9));
