// net.connect({ port, host, lookup, autoSelectFamily: true }) written as a literal: the lookup's answer is dialled
// address by address, its error is the socket's, and both backends build it.
import * as net from "node:net";

function watch(label: string, socket: net.Socket): Promise<void> {
  return new Promise((resolve) => {
    socket.on("data", (chunk) => {
      console.log(label, "data", chunk.toString());
    });
    socket.on("error", (e: Error) => {
      console.log(label, "error", e.message);
    });
    socket.on("close", (hadError) => {
      console.log(label, "close", hadError);
      resolve();
    });
  });
}

const twoAddresses: net.LookupFunction = (hostname, options, callback) => {
  console.log("lookup", hostname);
  callback(null, [{ address: "::1", family: 6 }, { address: "127.0.0.1", family: 4 }]);
};
const failing: net.LookupFunction = (hostname, options, callback) => {
  callback(new Error("no such name " + hostname), []);
};

const server = net.createServer((socket) => {
  socket.end("plain");
});
server.listen(0, "127.0.0.1", async () => {
  const port = server.address().port;
  for (let i = 0; i < 3; i++) {
    await watch("two " + i, net.connect({ port, host: "two.test", lookup: twoAddresses, autoSelectFamily: true }));
  }
  await watch("failing", net.connect({ port, host: "none.test", lookup: failing, autoSelectFamily: true }));
  server.close();
});
