"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.seen = void 0;
const after_1 = require("./after.cjs");
// Runs inside the cycle, but the class statement of the other module is above its require.
function look() {
    return after_1.Early.make();
}
exports.seen = look();
