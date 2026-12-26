'use strict'
var __importDefault = (this && this.__importDefault) || function (mod) {
  return (mod && mod.__esModule) ? mod : { "default": mod };
};
console.log('before')
const leaf_1 = __importDefault(require('reqleaf'))
console.log('after')
const untyped_1 = __importDefault(require('reqplain'))
const plain = require('reqleaf')

function inner () {
  return require('reqleaf')
}

exports.go = function () {
  return [
    (0, leaf_1.default)('d'),
    leaf_1.default === plain,
    require('reqleaf')('c'),
    require('reqleaf').tag,
    inner() === plain,
    inner()('i'),
    typeof leaf_1.default,
    (0, untyped_1.default)('u'),
    untyped_1.default === require('reqplain'),
    require('reqplain').tag
  ].join()
}
