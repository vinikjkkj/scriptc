"use strict";
function make() {
    return new Promise((resolve) => resolve({ socket: { n: 1, close() { return "closed"; } } }));
}
async function connect(fail) {
    const cleanup = (extra) => {
        console.log(socket.close(), socket.n, extra);
    };
    const { socket } = await make();
    cleanup(2);
    return socket.n;
}
async function early() {
    const read = () => socket.n;
    try {
        read();
    } catch (e) {
        console.log(e.constructor.name, e.message);
    }
    const { socket } = await make();
    console.log(read());
}
function go() {
    connect().then((n) => console.log(n)).then(early);
}
exports.go = go;

async function arrays() {
    const last = () => second + first;
    const [first, second] = await Promise.resolve(["a", "b"]);
    console.log(last());
}
exports.arrays = arrays;
