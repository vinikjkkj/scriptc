"use strict"
// b requires a while a is only partly run: the labels read what a holds then,
// and the finished values afterwards.
const a = require("./a.cjs")
console.log("after", a.check(1), a.check(2), a.check(3))
