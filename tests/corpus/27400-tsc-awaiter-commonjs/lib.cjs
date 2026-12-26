"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Client = void 0;
exports.sum = sum;
exports.later = later;
class Client {
    constructor(name) {
        this.name = name;
        this.log = [];
    }
    step(n) {
        return new Promise((resolve) => setTimeout(() => resolve(n * 2), 1));
    }
    run(n) {
        return __awaiter(this, void 0, void 0, function* () {
            this.log.push("start " + this.name);
            const a = yield this.step(n);
            const b = (yield this.step(a)) + 1;
            if (yield this.step(b))
                this.log.push("branch");
            return this.name + ":" + b;
        });
    }
    fail() {
        return __awaiter(this, void 0, void 0, function* () {
            yield this.step(1);
            throw new Error("boom " + this.name);
        });
    }
    wrapped() {
        return new Promise((resolve) => __awaiter(this, void 0, void 0, function* () {
            const v = yield this.step(21);
            resolve(v);
        }));
    }
}
exports.Client = Client;
/** @param {number[]} xs */
function sum(xs) {
    return __awaiter(this, void 0, void 0, function* () {
        let t = 0;
        for (const x of xs)
            t += yield x;
        return t;
    });
}
/** @param {string[]} order
 * @param {string} tag */
function later(order, tag) {
    return __awaiter(this, void 0, void 0, function* () {
        order.push(tag + "1");
        yield null;
        order.push(tag + "2");
        yield Promise.resolve();
        order.push(tag + "3");
    });
}
