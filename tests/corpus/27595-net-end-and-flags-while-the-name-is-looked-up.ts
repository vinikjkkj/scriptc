// A socket dialed by name is writable and readable before the lookup answers, and end(data) made then delivers the
// data and the FIN once connected.
import net from "node:net";

const server = net.createServer((peer: net.Socket) => {
  let got = "";
  peer.on("data", (d: Buffer) => {
    got += d.toString();
  });
  peer.on("end", () => {
    console.log("server got", got);
    peer.end("bye");
  });
});

server.listen(0, () => {
  const address = server.address() as { port: number };
  const client = net.connect(address.port, "localhost");
  console.log("flags", client.writable, client.readable, client.destroyed);
  client.write("one ");
  client.end("two");
  console.log("after end", client.writable, client.destroyed);
  client.on("data", (d: Buffer) => console.log("client got", d.toString()));
  client.on("close", () => {
    console.log("closed");
    server.close();
  });
});
