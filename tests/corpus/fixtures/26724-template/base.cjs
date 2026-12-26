"use strict";
const events = require("events");
class Base extends events.EventEmitter {
  constructor() {
    super();
    this.prefix = "base";
  }
  run(v) {
    return this.hook(v);
  }
  later(v) {
    return Promise.resolve().then(() => this.hook(v));
  }
  options() {
    return this.opt({}, { port: 3 });
  }
  listen() {
    let seen = "";
    this.on("x", (v) => {
      seen = this.hook(v);
    });
    this.emit("x", "evented");
    return seen;
  }
}
exports.Base = Base;
