"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Late = void 0;
const back_1 = require("./back.cjs");
class Late { hi() { return "late"; } static make() { return 1; } }
exports.Late = Late;
(0, back_1.run)();
