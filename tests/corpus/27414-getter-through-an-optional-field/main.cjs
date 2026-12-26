// A getter read through a field that a method assigns first, so it is `K | undefined` or `K | null` to the checker.
const lib = require("./lib.cjs");
lib.go();
lib.more();
