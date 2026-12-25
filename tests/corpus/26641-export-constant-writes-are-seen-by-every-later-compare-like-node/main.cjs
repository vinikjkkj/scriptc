"use strict"
// Every way of writing an export object after its module ran: the compare sites
// read what the object holds now, before and after each write.
const Types = require("./types.cjs")
const lib = require("./lib.cjs")
const show = (label) => {
  const out = []
  for (let v = 0; v < 12; v++) out.push(lib.name(v))
  console.log(label, out.join(" "), Types.LONG === 3, Types.LONG === 30)
}
show("start")
Types.LONG = 4
show("member")
Types.LONG += 1
show("compound")
Types["SHORT"] = 6
show("literal-key")
const key = "TI" + "NY"
Types[key] = 7
show("computed-key")
lib.set("INT24", 8)
show("written-by-another-module")
Object.assign(Types, { TINY: 1, SHORT: 2 })
show("assign")
lib.del("TINY")
show("delete-first-position")
Types.TINY = 10
show("re-added-at-the-end")
lib.del("DECIMAL")
lib.del("0")
show("earlier-positions-removed")
Object.defineProperty(Types, "LONG", { value: 11, enumerable: true, writable: true, configurable: true })
show("define-data")
let calls = 0
Object.defineProperty(Types, "SHORT", {
  get() {
    calls++
    return calls > 3 ? 2 : 5
  },
  enumerable: true,
  configurable: true,
})
show("getter")
console.log("getter calls", calls)
Object.defineProperty(Types, "LONG", { value: 3, enumerable: false, configurable: true })
show("hidden")
lib.del("LONG")
show("deleted")
Types.LONG = "3"
show("string-value")
Types.LONG = { valueOf: () => 3 }
show("object-value")
console.log(Types.LONG === Types.LONG, Types.MISSING === undefined)
