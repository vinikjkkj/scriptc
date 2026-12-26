// tls.connect({ socket }) speaks TLS over a connection that is already open (a proxy tunnel's upgrade).
import * as fs from "node:fs";
import * as net from "node:net";
import * as tls from "node:tls";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");

const server = tls.createServer({ key, cert }, (c) => {
  c.on("data", (d: Buffer) => c.end("echo " + String(d)));
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const raw = net.connect(port, "127.0.0.1", () => {
    let got = "";
    const more: any = { servername: "localhost" };
    const secure = tls.connect({ ...more, socket: raw, ca }, () => {
      console.log("secure");
      secure.write("over");
    });
    secure.write("early ");
    secure.on("data", (d: Buffer) => { got += String(d); });
    secure.on("end", () => { console.log(got.startsWith("echo early")); server.close(); });
  });
});
