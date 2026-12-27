// Probe: a server answers an upload early and closes; what the client is told, and in which order.
import * as net from "node:net";
import * as tls from "node:tls";
import * as http from "node:http";
import * as https from "node:https";
import { Readable } from "node:stream";

const key = `-----BEGIN EC PRIVATE KEY-----
MHcCAQEEIBRbyFqnFoJ1Ptp+e85J1kZdfXOgZC3AVhuknG4vCdFHoAoGCCqGSM49
AwEHoUQDQgAE+Q5kA/xmP5NAsE5Iry7b3M6+2R+EDlMjYYAfGy8tY+Bm1NbM/MS8
rX5FWa5axU0LtFgID7zztcQs9kF18ACXrA==
-----END EC PRIVATE KEY-----
`;
const cert = `-----BEGIN CERTIFICATE-----
MIIB0jCCAXigAwIBAgIUQ5nO7P8omev2Wtrf+4VkXVcHca8wCgYIKoZIzj0EAwIw
GzEZMBcGA1UEAwwQdHNuYXRpdmUgdGVzdCBDQTAgFw0yNjA3MTYyMDM3MDhaGA8y
MTI2MDYyMjIwMzcwOFowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0C
AQYIKoZIzj0DAQcDQgAE+Q5kA/xmP5NAsE5Iry7b3M6+2R+EDlMjYYAfGy8tY+Bm
1NbM/MS8rX5FWa5axU0LtFgID7zztcQs9kF18ACXrKOBnjCBmzAJBgNVHRMEAjAA
MAsGA1UdDwQEAwIFoDATBgNVHSUEDDAKBggrBgEFBQcDATAsBgNVHREEJTAjggls
b2NhbGhvc3SHBH8AAAGHEAAAAAAAAAAAAAAAAAAAAAEwHQYDVR0OBBYEFEd3Olw5
l3MYObGKBheMvKX+obJeMB8GA1UdIwQYMBaAFPshJbeBgppdQm5lhrY6sPogFlsF
MAoGCCqGSM49BAMCA0gAMEUCIQCP7PdVl7Ypk341DahJ0clD8EyY20r3s2qgXI+l
56OBTwIga88H3XE/9nagiF1pNHG6LtP6cnykORufpW8/KKi9hm8=
-----END CERTIFICATE-----
`;
const big = Buffer.alloc(16 * 1024 * 1024, 97);
const small = Buffer.alloc(16, 97);

function answer(status: number): string {
  return "HTTP/1.1 " + status + " Refused\r\nconnection: close\r\ncontent-length: 7\r\n\r\ntoo big";
}

function upload(label: string, secure: boolean, status: number, body: Buffer, how: string, relayed: boolean): Promise<void> {
  return new Promise<void>((done) => {
    const peers: net.Socket[] = [];
    const early = (c: net.Socket): void => {
      let first = true;
      c.on("error", () => {});
      c.on("data", () => {
        if (!first) return;
        first = false;
        c.write(answer(status));
        c.destroy();
      });
    };
    const srv: net.Server = secure ? tls.createServer({ key, cert }, early) : net.createServer(early);
    srv.listen(0, "127.0.0.1", () => {
      const real = (srv.address() as any).port;
      // a relay in front, as a tunnel is: it pipes both ways and passes the server's close on
      const relay = net.createServer((c) => {
        const u = net.connect(real, "127.0.0.1");
        peers.push(c);
        peers.push(u);
        c.on("error", () => u.destroy());
        u.on("error", () => c.destroy());
        c.pipe(u);
        u.pipe(c);
      });
      relay.listen(0, "127.0.0.1", () => {
        const port = relayed ? (relay.address() as any).port : real;
        const headers: Record<string, string> = { "content-length": String(body.length) };
        if (how === "expect") headers["expect"] = "100-continue";
        const opts = { host: "127.0.0.1", port, method: "POST", path: "/", headers, rejectUnauthorized: false };
        const answered = (res: http.IncomingMessage): void => {
          console.log(label, "response", res.statusCode);
          res.on("data", (d: Buffer) => console.log(label, "data", d.toString()));
          res.on("end", () => console.log(label, "res end"));
          res.on("error", (e: NodeJS.ErrnoException) => console.log(label, "res error", e.code, e.message));
          res.on("close", () => console.log(label, "res close", res.complete));
        };
        const req: http.ClientRequest = secure ? https.request(opts, answered) : http.request(opts, answered);
        req.on("error", (e: NodeJS.ErrnoException) => console.log(label, "req error", e.code, e.syscall, e.message));
        req.on("finish", () => console.log(label, "req finish"));
        req.on("close", () => {
          console.log(label, "req close");
          setTimeout(() => {
            for (const p of peers) p.destroy();
            relay.close();
            srv.close(() => done());
          }, 100);
        });
        if (how === "end") req.end(body);
        else if (how === "pipe") {
          let sent = 0;
          const src = new Readable({
            read() {
              if (sent >= body.length) {
                this.push(null);
                return;
              }
              const chunk = body.subarray(sent, sent + 65536);
              sent += chunk.length;
              this.push(chunk);
            },
          });
          src.pipe(req);
        } else {
          req.on("continue", () => req.end(body));
          req.flushHeaders();
        }
      });
    });
  });
}

async function viaFetch(label: string, body: Buffer): Promise<void> {
  const srv = net.createServer((c) => {
    let first = true;
    c.on("error", () => {});
    c.on("data", () => {
      if (!first) return;
      first = false;
      c.write(answer(413));
      c.destroy();
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  try {
    const res = await fetch("http://127.0.0.1:" + (srv.address() as any).port + "/", { method: "POST", body });
    console.log(label, "status", res.status);
    console.log(label, "text", await res.text());
  } catch (e) {
    const x = e as Error & { cause?: NodeJS.ErrnoException };
    console.log(label, "rejected", x.name, x.message, x.cause === undefined ? "" : x.cause.code);
  }
  await new Promise<void>((r) => srv.close(() => r()));
}

async function main(): Promise<void> {
  for (const secure of [false, true]) {
    for (const how of ["end", "pipe", "expect"]) {
      for (const size of ["small", "big"]) {
        const label = (secure ? "https " : "http ") + how + " " + size;
        await upload(label, secure, 413, size === "big" ? big : small, how, false);
      }
    }
    for (const status of [403, 401]) await upload((secure ? "https " : "http ") + status, secure, status, big, "end", false);
    for (const how of ["end", "pipe"]) await upload((secure ? "https " : "http ") + "relayed " + how, secure, 413, big, how, true);
  }
  await viaFetch("fetch small", small);
  await viaFetch("fetch big", big);
  console.log("done");
}

main();
