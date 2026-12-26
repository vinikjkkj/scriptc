// TypeScript enums as tsc emits them for CommonJS: an object filled through the exports member.
const lib = require("./lib.cjs");
console.log(lib.commandByte("connect"), lib.commandByte("associate"), lib.Command.bind);
console.log(lib.replyName(90), lib.replyName(92), lib.replyName(7));
console.log(lib.Auth.UserPass, lib.Kind.B, lib.localName(0));
console.log(lib.Command[2], lib.Reply.Failed);
console.log(Object.keys(lib.Command).join(","), JSON.stringify(lib.Auth));
const loose = String(process.argv.length > 9 ? "x" : "bind");
console.log(lib.commandByte(loose), lib.commandByte("nope"), lib.replyName(loose.length));

// runtime string keys over an enum of another module: name to number, number to name, a miss
const { f, g } = require("./use.cjs");
f({ command: "bind", code: Buffer.from([91]) });
f({ command: "zz", code: Buffer.from([1]) });
g({ command: "bind" });
g({ command: "associate" });
