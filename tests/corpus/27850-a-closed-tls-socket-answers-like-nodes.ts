// What a TLS socket still answers once it is closed, on the client and on the server side: the runtime frees the
// TLS engine at 'close', and every member keeps Node's answer.
import * as fs from "fs";
import * as tls from "tls";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");

function kind(value: any): string {
  return value === null ? "null" : value === undefined ? "undefined" : "set";
}

function answers(label: string, sock: any): void {
  const peer = sock.getPeerCertificate();
  const shown = peer === null || peer === undefined ? kind(peer) : Object.keys(peer).length > 0 ? "cert" : "empty";
  console.log(label, "authorized", sock.authorized, sock.authorizationError, "encrypted", sock.encrypted, "destroyed", sock.destroyed,
    "peer", shown, "protocol", sock.getProtocol(), "cipher", kind(sock.getCipher()), "reused", sock.isSessionReused(), "session", kind(sock.getSession()));
}

const server = tls.createServer({ key, cert }, (s) => {
  s.on("error", () => {});
  s.on("data", (d: Buffer) => s.write("pong:" + d.toString()));
  s.on("end", () => s.end());
  s.on("close", () => {
    answers("server close", s);
    setTimeout(() => {
      answers("server later", s);
      server.close();
    }, 20);
  });
});

server.listen(0, () => {
  const port = (server.address() as any).port;
  let session: Buffer | undefined;
  const sock = tls.connect({ port, host: "localhost", ca }, () => sock.write("x"));
  sock.on("session", (s: Buffer) => { session = s; });
  sock.on("data", (d: Buffer) => {
    console.log("data", d.toString());
    answers("open", sock);
    sock.end();
  });
  sock.on("error", (e: Error) => console.log("error", e.message));
  sock.on("close", () => {
    answers("close", sock);
    console.log("offered session", session !== undefined && session.length > 0);
    setTimeout(() => {
      answers("later", sock);
      sock.end();
    }, 10);
  });
});
