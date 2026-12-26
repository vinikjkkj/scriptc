'use strict'
console.log('leaf evaluated')

// The whole export is a factory's RESULT: a function that carries members (the shape of debug's node.js).
function setup (env) {
  function make (ns) {
    return ns + ':' + env.mode
  }
  make.tag = 'tag'
  return make
}

exports.mode = 'm'
module.exports = setup(exports)
