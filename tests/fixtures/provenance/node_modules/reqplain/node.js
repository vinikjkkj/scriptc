'use strict'
// The implementation the entry re-exports (debug: index.js -> node.js).
function make (ns) {
  return 'plain:' + ns
}
function setup () {
  make.tag = 'untyped'
  return make
}
module.exports = setup()
