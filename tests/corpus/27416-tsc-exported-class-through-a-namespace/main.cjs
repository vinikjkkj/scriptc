// An `export class` as tsc emits it (`exports.C = void 0` above, `exports.C = C` below), reached through the module binding.
const lib_1 = require("./lib.cjs");
console.log(new lib_1.Client(1).hi());
console.log(lib_1.Client.create(2).hi());
console.log(lib_1.Other.twice(4), lib_1.Client.name, typeof lib_1.Other);
const { Client } = require("./lib.cjs");
console.log(Client.create(3).hi(), new Client(5).hi());
const two_1 = require("./two.cjs");
const fn_1 = require("./fn.cjs");
const cn_1 = require("./cn.cjs");
console.log(new two_1.A().hi(), new two_1.B().hi(), two_1.A.who(), two_1.B.who());
console.log(new fn_1.K().hi(), fn_1.K.who(), fn_1.twice(4), typeof fn_1.twice);
console.log(new cn_1.Q().hi(), cn_1.Q.who(), cn_1.LIMIT);
console.log(Object.keys(two_1).join(), Object.keys(fn_1).join(), Object.keys(cn_1).join());
const cycle_1 = require("./cycle.cjs");
console.log(new cycle_1.Late().hi());
console.log(require("./after.cjs").Early.make());
