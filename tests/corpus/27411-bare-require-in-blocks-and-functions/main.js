// The same statement inside a block, a function, a condition and a try, in a CommonJS .js file.
console.log("start");
{
  require("./block.js");
}
function go() {
  require("./func.js");
}
console.log("before go");
go();
go();
if (process.argv.length > 0) require("./cond.js");
try {
  require("./tried.js");
} catch (e) {
  console.log("caught");
}
console.log("end");
