// What a socket that never connected emits after destroy(err), end() or push() comes from the nextTick queue: before the
// promise reactions queued meanwhile, and before an error an agent's createSocket delivers from a promise chain.
const http = require("node:http");
const net = require("node:net");

class Refusing extends http.Agent {
  createSocket(req, options, cb) {
    Promise.resolve()
      .then(async () => {
        throw new Error("refused here");
      })
      .then(() => {}, (err) => cb(err));
  }
}

const request = http.request({ host: "127.0.0.1", port: 1, agent: new Refusing() });
request.on("error", (e) => console.log("request", e.message));
request.end();

const socket = new net.Socket();
socket.on("error", (e) => console.log("socket", e.message));
socket.on("close", () => console.log("socket close"));
process.nextTick(() => console.log("tick before"));
socket.destroy(new Error("destroyed"));
process.nextTick(() => console.log("tick after"));
Promise.resolve().then(() => console.log("promise"));

setImmediate(() => {
  const second = new net.Socket();
  second.on("close", () => console.log("second close"));
  Promise.resolve().then(() => {
    second.destroy();
    Promise.resolve().then(() => console.log("a reaction")).then(() => console.log("another"));
    process.nextTick(() => console.log("a tick"));
  });
});
