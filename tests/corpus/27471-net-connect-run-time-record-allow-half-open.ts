// net.connect over a run-time options record honours allowHalfOpen: after the peer's FIN the socket still writes.
import * as net from "node:net";

const server = net.createServer((c) => {
  let got = "";
  c.on("data", (d) => {
    got += String(d);
  });
  c.on("end", () => {
    console.log("server got", JSON.stringify(got));
    server.close();
  });
  c.end("bye");
});
server.listen(0, () => {
  const bag = JSON.parse('{"host":"127.0.0.1","allowHalfOpen":true}');
  bag.port = (server.address() as { port: number }).port;
  const s = net.connect(bag);
  s.on("data", (d) => console.log("client got", String(d)));
  s.on("end", () => {
    console.log("client end");
    s.end("late");
  });
});
