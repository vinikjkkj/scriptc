"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const net = require("net");
const base_1 = require("./base.cjs");
class Direct extends base_1.Base {
    connect(req, opts) {
        return net.connect(Number(opts.port), "127.0.0.1");
    }
}
exports.Direct = Direct;
