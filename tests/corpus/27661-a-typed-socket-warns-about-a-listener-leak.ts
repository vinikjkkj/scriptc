// A statically typed socket prints Node's MaxListenersExceededWarning once per event, counting Node's own 'end'
// listener, delivers it to process.on("warning"), and setMaxListeners moves or lifts the limit.
import net from "node:net";

process.on("warning", (w: Error) => console.log("warning:", w.name, w.message));

const many = (n: number, add: () => void): void => {
  for (let i = 0; i < n; i++) add();
};

const server = net.createServer((accepted: net.Socket) => {
  accepted.setMaxListeners(2);
  accepted.on("error", () => {});
  accepted.on("error", () => {});
  console.log("accepted at the limit", accepted.listenerCount("error"), accepted.getMaxListeners());
  accepted.on("error", () => {});
  accepted.on("error", () => {});
  accepted.end();
});

server.listen(0, () => {
  const address = server.address() as { port: number };
  const client = net.connect(address.port, "127.0.0.1");
  many(10, () => client.on("error", () => {}));
  console.log("ten", client.listenerCount("error"));
  client.on("error", () => {});
  client.on("error", () => {});
  many(9, () => client.on("end", () => {}));
  console.log("end", client.listenerCount("end"));
  client.on("end", () => {});
  client.setMaxListeners(0);
  many(20, () => client.on("timeout", () => {}));
  console.log("unlimited", client.listenerCount("timeout"), client.getMaxListeners());
  client.on("close", () => server.close());
  client.resume();
});
