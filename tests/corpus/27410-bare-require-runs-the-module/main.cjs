// A `require("x");` statement of a CommonJS module runs that module, once, at that point.
console.log("main1");
require("./top.cjs");
console.log("main2");
require("./top.cjs");
require("./mid.cjs");
require("./a.cjs");
void require("./voided.cjs");
let n = 0;
n++, require("./comma.cjs");
(require("./paren.cjs"));
require("node:fs");
require("events");
console.log("main3", n);
