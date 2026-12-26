// A TLS echo server for one connection: prints its port, echoes, exits when the peer is done.
import * as fs from "node:fs";
import * as tls from "node:tls";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");

const server = tls.createServer({ key, cert }, (c) => {
  c.on("data", (d: Buffer) => {
    c.write(d);
  });
  c.on("end", () => {
    c.end();
    server.close();
  });
});
server.listen(0, "127.0.0.1", () => {
  console.log("PORT", (server.address() as { port: number }).port);
});
