// An `export class` as tsc emits it (`exports.C = void 0` above, `exports.C = C` below), reached through the module binding.
const lib_1 = require("./lib.cjs");
console.log(new lib_1.Client(1).hi());
console.log(lib_1.Client.create(2).hi());
console.log(lib_1.Other.twice(4), lib_1.Client.name, typeof lib_1.Other);
const { Client } = require("./lib.cjs");
console.log(Client.create(3).hi(), new Client(5).hi());
