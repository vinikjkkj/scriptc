"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Client = void 0;
class Client {
    constructor(o) { this.o = o; }
    hi() { return `hi ${this.o}`; }
    static create(o) { return new Promise((resolve) => resolve({ socket: new Client(o) })); }
}
exports.Client = Client;
