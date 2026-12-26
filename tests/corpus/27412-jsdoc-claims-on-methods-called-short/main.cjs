// JSDoc claims on methods: a parameter a call leaves out, and a `Function` parameter run with .call.
const { make, read } = require("./lib.cjs");
make();
read();
require("./writer.cjs").go();
require("./connect.cjs").go();
