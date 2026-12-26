'use strict';
const { isUtf8 } = require('buffer');
const _isValidUTF8 = (buf) => 'own ' + buf.length;
function isBlob(v) { return false; }
module.exports = { isBlob, isValidUTF8: _isValidUTF8 };
if (isUtf8) {
  module.exports.isValidUTF8 = function (buf) {
    return buf.length < 24 ? _isValidUTF8(buf) : 'native ' + isUtf8(buf);
  };
} else if (!process.env.WS_NO_UTF_8_VALIDATE) {
  try {
    const other = require('utf-8-validate');
    module.exports.isValidUTF8 = function (buf) { return other(buf); };
  } catch (e) {}
}
