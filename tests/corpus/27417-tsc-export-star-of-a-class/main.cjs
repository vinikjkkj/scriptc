// `export * from` as tsc emits it, over a class: static call, construction and await through the module binding.
const index_1 = require("./index.cjs");
async function go() {
    const { socket } = await index_1.Client.create(1);
    console.log(socket.hi(), new index_1.Client(2).hi(), Object.keys(index_1).join());
}
go();
const first_1 = require("./star-first.cjs");
console.log(new first_1.Client(4).hi());
