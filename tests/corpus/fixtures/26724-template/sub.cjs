"use strict";
const base = require("./base.cjs");
class Sub extends base.Base {
  hook(v) {
    return this.prefix + " sub " + v;
  }
  opt(request, options) {
    return "port " + Number(options.port);
  }
}
class Other extends base.Base {
  hook(v) {
    return this.prefix + " other " + v;
  }
}
exports.Sub = Sub;
exports.Other = Other;
