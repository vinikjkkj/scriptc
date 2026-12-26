"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Other = exports.Client = void 0;
class Client {
    constructor(o) { this.o = o; }
    hi() { return `hi ${this.o}`; }
    static create(o) { return new Client(o); }
}
exports.Client = Client;
class Other {
    static twice(n) { return n * 2; }
}
exports.Other = Other;
