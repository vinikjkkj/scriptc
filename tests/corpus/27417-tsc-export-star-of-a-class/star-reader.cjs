"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.run = run;
const first_1 = require("./star-first.cjs");
// The star copy ran before the cycle was entered, so every read is after it.
function run() {
    console.log(typeof first_1.Client, new first_1.Client(3).hi());
}
