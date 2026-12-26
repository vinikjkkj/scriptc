"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const net = require("net");
const http = require("http");
const http_1 = require("http");
const INTERNAL = Symbol('AgentBaseInternalState');
class Base extends http_1.Agent {
    constructor(opts) {
        super(opts);
        this[INTERNAL] = {};
    }
    isSecureEndpoint(options) {
        if (options) {
            if (typeof options.secureEndpoint === 'boolean') return options.secureEndpoint;
            if (typeof options.protocol === 'string') return options.protocol === 'https:';
        }
        const { stack } = new Error();
        if (typeof stack !== 'string') return false;
        return stack.split('\n').some((l) => l.indexOf('(https.js:') !== -1 || l.indexOf('node:https:') !== -1);
    }
    getName(options) {
        return super.getName(options);
    }
    createSocket(req, options, cb) {
        const connectOpts = { ...options, secureEndpoint: this.isSecureEndpoint(options) };
        Promise.resolve()
            .then(() => this.connect(req, connectOpts))
            .then((socket) => {
            this[INTERNAL].currentSocket = socket;
            super.createSocket(req, options, cb);
        }, (err) => { cb(err); });
    }
    createConnection() {
        const socket = this[INTERNAL].currentSocket;
        this[INTERNAL].currentSocket = undefined;
        if (!socket) throw new Error('No socket was returned in the `connect()` function');
        return socket;
    }
    get defaultPort() {
        return (this[INTERNAL].defaultPort ?? (this.protocol === 'https:' ? 443 : 80));
    }
    set defaultPort(v) {
        if (this[INTERNAL]) this[INTERNAL].defaultPort = v;
    }
    get protocol() {
        return (this[INTERNAL].protocol ?? (this.isSecureEndpoint() ? 'https:' : 'http:'));
    }
    set protocol(v) {
        if (this[INTERNAL]) this[INTERNAL].protocol = v;
    }
}
exports.Base = Base;
