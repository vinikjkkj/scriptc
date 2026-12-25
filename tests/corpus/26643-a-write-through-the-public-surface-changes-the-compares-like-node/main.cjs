"use strict"
// The constants are handed to the caller through the package's public surface, so a user can rewrite them under the reader's feet.
const lib = require("./reader.cjs")
const show = () => console.log(lib.read(1), lib.read(2), lib.read(20))
show()
function put(o, k, v) {
  o[k] = v
}
lib.publish((t) => put(t, "SHORT", 20))
show()
lib.publish((t) => put(t, "TINY", 2))
show()
