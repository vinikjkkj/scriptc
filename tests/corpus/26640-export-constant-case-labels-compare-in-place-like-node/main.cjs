"use strict"
// Case labels and strict compares against the members of another module's export
// object (numbers, strings, booleans, -0, NaN, a missing member) over every kind
// of discriminant.
const Types = require("./types.cjs")
const names = []
for (const t in Types) names.push(t)
function read(type) {
  switch (type) {
    case Types.TINY:
      return "tiny"
    case Types.SHORT:
      return "short"
    case Types.LONG:
    case Types.DECIMAL:
      return "long-or-decimal"
    case Types.NAME:
      return "name"
    case Types.YES:
      return "yes"
    case Types.NAN:
      return "nan"
    case Types.ABSENT:
      return "absent"
    default:
      return "other"
  }
}
const inputs = JSON.parse('[1,2,3,0,9,"1","long","lon",true,false,null,{}]')
inputs.push(-0, NaN, undefined)
function compare(x) {
  return [x !== Types.LONG, x === Types.NEG, x === Types.NAME, Types.TINY === x].join()
}
for (let i = 0; i < inputs.length; i++) console.log(i, read(inputs[i]), compare(inputs[i]))
console.log(names.length, Object.keys(Types).join())
