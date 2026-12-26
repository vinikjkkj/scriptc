'use strict'
// The shape of mysql2's constants/types.js: a number -> name literal, then name -> number members on the same object.
module.exports = { 1: 'TINY', 2: 'SHORT' }
module.exports.TINY = 1
module.exports.SHORT = 2
module.exports.LONG = 3
module.exports.ALSO_LONG = 3
module.exports.VARIABLE_LENGTH_BINARY_GEOMETRY = 255
module.exports.NOTHING = NaN
module.exports.ZERO = 0
module.exports.LATER = 40
