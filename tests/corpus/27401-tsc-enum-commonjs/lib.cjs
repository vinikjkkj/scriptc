"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Kind = exports.Auth = exports.Reply = exports.Command = void 0;
exports.commandByte = commandByte;
exports.replyName = replyName;
exports.localName = localName;
var Command;
(function (Command) {
    Command[Command["connect"] = 1] = "connect";
    Command[Command["bind"] = 2] = "bind";
    Command[Command["associate"] = 3] = "associate";
})(Command || (exports.Command = Command = {}));
var Reply;
(function (Reply) {
    Reply[Reply["Granted"] = 90] = "Granted";
    Reply[Reply["Failed"] = 91] = "Failed";
    Reply[Reply["Rejected"] = 92] = "Rejected";
})(Reply || (exports.Reply = Reply = {}));
var Auth;
(function (Auth) {
    Auth[Auth["NoAuth"] = 0] = "NoAuth";
    Auth[Auth["UserPass"] = 2] = "UserPass";
})(Auth || (exports.Auth = Auth = {}));
var Kind;
(function (Kind) {
    Kind["A"] = "alpha";
    Kind["B"] = "beta";
})(Kind || (exports.Kind = Kind = {}));
var Local;
(function (Local) {
    Local[Local["X"] = 0] = "X";
    Local[Local["Y"] = 1] = "Y";
})(Local || (Local = {}));
/** @param {string} name */
function commandByte(name) { return Command[name]; }
/** @param {number} code */
function replyName(code) { return `${Reply[code]}`; }
function localName(n) { return String(Local[n]) + Local.Y; }
