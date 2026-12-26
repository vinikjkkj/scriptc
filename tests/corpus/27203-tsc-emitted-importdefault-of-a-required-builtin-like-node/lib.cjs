// The CommonJS shape tsc emits for `import x from "..."` of a Node built-in, and the same under __importStar read through `default`.
"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const assert_1 = __importDefault(require("assert"));
const events_1 = __importDefault(require("node:events"));
const util_1 = __importDefault(require("util"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
exports.run = run;
function run() {}
function f(n) {
    (0, assert_1.default)(n > 0, "positive");
    assert_1.default.strictEqual(n, n);
    return n;
}
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) result[k] = mod[k];
    result["default"] = mod;
    return result;
};
const os = __importStar(require("os"));
console.log(os.default.EOL.length > 0, os.EOL === os.default.EOL);
const e = new events_1.default();
e.on("x", (v) => console.log("got", v));
e.emit("x", util_1.default.format("%s=%d", "a", f(1)));
console.log(path_1.default.posix.join("a", "b"), typeof fs_1.default.readFileSync);
try { f(0); } catch (err) { console.log(err.name, err.message); }
