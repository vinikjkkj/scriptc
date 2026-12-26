// tls.connect({ socket }) emits nothing on the socket it takes over that has already been emitted: the plain socket's
// 'connect' listeners ran at the TCP connect and do not run again at the TLS handshake. A program that builds its TLS
// layer in an on('connect') handler built a second one before.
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
  let connects = 0;
  let onces = 0;
  const raw = net.connect(port, "127.0.0.1");
  raw.once("connect", () => {
    onces++;
  });
  raw.on("connect", () => {
    connects++;
    let got = "";
    const more: any = { servername: "localhost" };
    const secure = tls.connect({ ...more, socket: raw, ca }, () => {
      console.log("secure", connects, onces);
      secure.write("over");
    });
    secure.on("data", (d: Buffer) => {
      got += String(d);
    });
    secure.on("end", () => {
      console.log(got, connects, onces);
      server.close();
    });
  });
});
