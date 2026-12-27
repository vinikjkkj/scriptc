// What a TLS socket still answers once it is closed, on the client and on the server side: the runtime frees the
// TLS engine at 'close', and every member keeps Node's answer.
import * as fs from "fs";
import * as tls from "tls";
import * as https from "https";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");

function kind(value: any): string {
  return value === null ? "null" : value === undefined ? "undefined" : "set";
}

// the two sides settle on their own, so each keeps its lines and they are printed together at the end. The server's two
// connections overlap too (the first one's 20 ms timer against the second one's network 'close'), so each keeps its own.
const serverSide: string[][] = [[], []];
const clientSide: string[] = [];

function answers(label: string, sock: any, lines: string[]): void {
  const peer = sock.getPeerCertificate();
  const shown = peer === null || peer === undefined ? kind(peer) : Object.keys(peer).length > 0 ? "cert" : "empty";
  const line = [label, "authorized", sock.authorized, sock.authorizationError, "encrypted", sock.encrypted, "destroyed", sock.destroyed,
    "peer", shown, "protocol", sock.getProtocol(), "cipher", kind(sock.getCipher()), "reused", sock.isSessionReused(), "session", kind(sock.getSession())]
    .map((part) => String(part))
    .join(" ");
  lines.push(line);
}

let served = 0;

// the session of a closed connection still resumes the next one
function resume(port: number, session: Buffer): void {
  const again = tls.connect({ port, host: "localhost", ca, session }, () => {
    clientSide.push("resumed " + String(again.isSessionReused()));
    again.end();
  });
  again.on("error", (e: Error) => console.log("error", e.message));
}

function kept(label: string, sock: any): void {
  console.log(label, "authorized", sock.authorized, "protocol", sock.getProtocol());
}

// an https agent keeping its socket for the second request, then dropping it
function agent(): void {
  for (const lines of serverSide) console.log(lines.join("\n"));
  console.log(clientSide.join("\n"));
  const web = https.createServer({ key, cert }, (q, r) => r.end("ok"));
  web.listen(0, () => {
    const keep = new https.Agent({ keepAlive: true, maxSockets: 1 });
    const port = (web.address() as any).port;
    let left = 3;
    const ask = (): void => {
      https.get({ host: "localhost", port, ca, agent: keep }, (res) => {
        const raw = res.socket;
        res.on("data", () => {});
        res.on("end", () => {
          kept("request", raw);
          if (--left > 0) return void setImmediate(ask);
          raw.on("close", () => {
            kept("agent socket closed", raw);
            web.close();
          });
          keep.destroy();
        });
      });
    };
    ask();
  });
}

let accepted = 0;
const server = tls.createServer({ key, cert }, (s) => {
  const lines = serverSide[accepted++]!;
  s.on("error", () => {});
  s.on("data", (d: Buffer) => s.write("pong:" + d.toString()));
  s.on("end", () => s.end());
  s.on("close", () => {
    answers("server close", s, lines);
    setTimeout(() => {
      answers("server later", s, lines);
      if (++served === 2) {
        server.close();
        agent();
      }
    }, 20);
  });
});

server.listen(0, () => {
  const port = (server.address() as any).port;
  let session: Buffer | undefined;
  const sock = tls.connect({ port, host: "localhost", ca }, () => sock.write("x"));
  sock.on("session", (s: Buffer) => { session = s; });
  sock.on("data", (d: Buffer) => {
    clientSide.push("data " + d.toString());
    answers("open", sock, clientSide);
    sock.end();
  });
  sock.on("error", (e: Error) => console.log("error", e.message));
  sock.on("close", () => {
    answers("close", sock, clientSide);
    clientSide.push("offered session " + String(session !== undefined && session.length > 0));
    setTimeout(() => {
      answers("later", sock, clientSide);
      if (session !== undefined) resume(port, session);
      sock.end();
    }, 10);
  });
});
