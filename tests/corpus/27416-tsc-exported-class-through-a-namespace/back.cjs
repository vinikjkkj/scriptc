"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.run = run;
const cycle_1 = require("./cycle.cjs");
// Reads the other module of the cycle only after its class statement ran.
function run() {
    console.log(typeof cycle_1.Late, new cycle_1.Late().hi(), cycle_1.Late.make());
}
