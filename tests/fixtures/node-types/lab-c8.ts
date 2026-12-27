import * as net from "node:net";

const server = net.createServer((c) => c.end("hi"));
server.listen(0, () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const s = net.connect(port, "127.0.0.1");
  console.log(s.listenerCount("data"), s.listenerCount("end"));
  s.on("data", () => {});
  s.on("data", () => {});
  s.once("end", () => {});
  console.log(s.listenerCount("data"), s.listenerCount("end"), s.listenerCount("nothing"));
  s.removeAllListeners("data");
  console.log(s.listenerCount("data"));
  s.resume();
  s.on("close", () => server.close());
});
