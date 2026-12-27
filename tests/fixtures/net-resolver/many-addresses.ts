/* eslint-disable @typescript-eslint/no-explicit-any -- the error shape is what the program prints */
// A name whose answer is longer than sixteen addresses: the one that listens is the twentieth, and a dial every
// one of eighteen refuses carries all eighteen errors.
import * as net from "node:net";
function watch(label: string, socket: net.Socket): Promise<void> {
  return new Promise((resolve) => {
    socket.on("connect", () => { console.log(label, "connect"); });
    socket.on("data", (chunk) => { console.log(label, "data", chunk.toString()); });
    socket.on("error", (e: any) => { console.log(label, "error", e.name, Array.isArray(e.errors) ? e.errors.length : 1); });
    socket.on("close", (hadError) => { console.log(label, "close", hadError); resolve(); });
  });
}
const server = net.createServer((socket) => { socket.end("plain"); });
server.listen(0, "127.0.0.1", async () => {
  const port = server.address().port;
  await watch("twentieth", net.connect(port, "many.test"));
  server.close(async () => {
    await watch("eighteen refused", net.connect(port, "none.test"));
  });
});
