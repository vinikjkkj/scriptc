// Probe: a Node server, in a process of its own, answers an upload early and closes; what the client is told, and in which order.
import * as http from "node:http";
import * as https from "node:https";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";

const serverSource = `
const net = require("node:net");
const tls = require("node:tls");
const key = "-----BEGIN EC PRIVATE KEY-----\\nMHcCAQEEIBRbyFqnFoJ1Ptp+e85J1kZdfXOgZC3AVhuknG4vCdFHoAoGCCqGSM49\\nAwEHoUQDQgAE+Q5kA/xmP5NAsE5Iry7b3M6+2R+EDlMjYYAfGy8tY+Bm1NbM/MS8\\nrX5FWa5axU0LtFgID7zztcQs9kF18ACXrA==\\n-----END EC PRIVATE KEY-----\\n";
const cert = "-----BEGIN CERTIFICATE-----\\nMIIB0jCCAXigAwIBAgIUQ5nO7P8omev2Wtrf+4VkXVcHca8wCgYIKoZIzj0EAwIw\\nGzEZMBcGA1UEAwwQdHNuYXRpdmUgdGVzdCBDQTAgFw0yNjA3MTYyMDM3MDhaGA8y\\nMTI2MDYyMjIwMzcwOFowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0C\\nAQYIKoZIzj0DAQcDQgAE+Q5kA/xmP5NAsE5Iry7b3M6+2R+EDlMjYYAfGy8tY+Bm\\n1NbM/MS8rX5FWa5axU0LtFgID7zztcQs9kF18ACXrKOBnjCBmzAJBgNVHRMEAjAA\\nMAsGA1UdDwQEAwIFoDATBgNVHSUEDDAKBggrBgEFBQcDATAsBgNVHREEJTAjggls\\nb2NhbGhvc3SHBH8AAAGHEAAAAAAAAAAAAAAAAAAAAAEwHQYDVR0OBBYEFEd3Olw5\\nl3MYObGKBheMvKX+obJeMB8GA1UdIwQYMBaAFPshJbeBgppdQm5lhrY6sPogFlsF\\nMAoGCCqGSM49BAMCA0gAMEUCIQCP7PdVl7Ypk341DahJ0clD8EyY20r3s2qgXI+l\\n56OBTwIga88H3XE/9nagiF1pNHG6LtP6cnykORufpW8/KKi9hm8=\\n-----END CERTIFICATE-----\\n";
const ports = {};
let next = 39400;
const early = (status) => (c) => {
  let first = true;
  c.on("error", () => {});
  c.on("data", () => {
    if (!first) return;
    first = false;
    c.write("HTTP/1.1 " + status + " Refused\\r\\nconnection: close\\r\\ncontent-length: 7\\r\\n\\r\\ntoo big");
    c.destroy();
  });
};
let left = 0;
const listen = (name, srv) => {
  left++;
  const own = next++;
  const front = next++;
  srv.listen(own, "127.0.0.1", () => {
    ports[name] = srv.address().port;
    const relay = net.createServer((c) => {
      const u = net.connect(ports[name], "127.0.0.1");
      c.on("error", () => u.destroy());
      u.on("error", () => c.destroy());
      c.pipe(u);
      u.pipe(c);
    });
    left++;
    relay.listen(front, "127.0.0.1", () => {
      ports["r" + name] = relay.address().port;
      left--;
    });
  });
};
const http = require("node:http");
const https = require("node:https");
for (const status of [413, 403, 401]) {
  listen("h" + status, net.createServer(early(status)));
  listen("s" + status, tls.createServer({ key, cert }, early(status)));
}
// graceful ones: the answer and a FIN while the upload is still read; and Node's own HTTP server, closing or keeping the socket
const fin = (c) => {
  let first = true;
  c.on("error", () => {});
  c.on("data", () => {
    if (!first) return;
    first = false;
    c.end("HTTP/1.1 413 Refused\\r\\nconnection: close\\r\\ncontent-length: 7\\r\\n\\r\\ntoo big");
  });
};
const refuse = (close) => (req, res) => {
  res.writeHead(413, close ? { connection: "close", "content-length": "7" } : { "content-length": "7" });
  res.end("too big");
};
listen("hfin", net.createServer(fin));
listen("sfin", tls.createServer({ key, cert }, fin));
listen("hclose", http.createServer(refuse(true)));
listen("sclose", https.createServer({ key, cert }, refuse(true)));
listen("hkeep", http.createServer(refuse(false)));
listen("skeep", https.createServer({ key, cert }, refuse(false)));
setTimeout(() => process.exit(0), 120000);
`;
const big = Buffer.alloc(16 * 1024 * 1024, 97);
const small = Buffer.alloc(16, 97);
function upload(ports: Record<string, number>, label: string, secure: boolean, status: number, body: Buffer, how: string, relayed: boolean, mode = ""): Promise<void> {
  return new Promise<void>((done) => {
        const port = ports[(relayed ? "r" : "") + (secure ? "s" : "h") + (mode === "" ? String(status) : mode)]!;
        const headers: Record<string, string> = { "content-length": String(body.length) };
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
        req.on("close", () => {
          console.log(label, "req close");
          setTimeout(done, 100);
        });
        if (how === "end") req.end(body);
        else {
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
        }
  });
}

async function viaFetch(label: string, port: number, body: Buffer): Promise<void> {
  try {
    const res = await fetch("http://127.0.0.1:" + port + "/", { method: "POST", body });
    console.log(label, "status", res.status);
    console.log(label, "text", await res.text());
  } catch (e) {
    const x = e as Error & { cause?: NodeJS.ErrnoException };
    console.log(label, "rejected", x.name, x.message, x.cause === undefined ? "" : x.cause.code);
  }
}

async function main(ports: Record<string, number>): Promise<void> {
  for (const secure of [false, true]) {
    for (const how of ["end", "pipe"]) {
      for (const size of ["small", "big"]) {
        const label = (secure ? "https " : "http ") + how + " " + size;
        await upload(ports, label, secure, 413, size === "big" ? big : small, how, false);
      }
    }
    for (const status of [403, 401]) await upload(ports, (secure ? "https " : "http ") + status, secure, status, big, "end", false);
    for (const how of ["end", "pipe"]) await upload(ports, (secure ? "https " : "http ") + "relayed " + how, secure, 413, big, how, true);
  }
  for (const secure of [false, true]) {
    for (const mode of ["fin", "close", "keep"]) {
      for (const how of ["end", "pipe"]) {
        await upload(ports, (secure ? "https " : "http ") + mode + " " + how, secure, 413, big, how, false, mode);
      }
    }
  }
  for (const mode of ["fin", "close", "keep"]) await viaFetch("fetch " + mode, ports["h" + mode]!, big);
  await viaFetch("fetch small", ports["h413"]!, small);
  await viaFetch("fetch big", ports["h413"]!, big);
  console.log("done");
}

const child = spawn("node", ["-e", serverSource], { stdio: "ignore" });
const ports: Record<string, number> = {};
let port = 39400;
for (const status of [413, 403, 401]) {
  for (const kind of ["h", "s"]) {
    ports[kind + status] = port++;
    ports["r" + kind + status] = port++;
  }
}
for (const mode of ["fin", "close", "keep"]) {
  for (const kind of ["h", "s"]) {
    ports[kind + mode] = port++;
    ports["r" + kind + mode] = port++;
  }
}
setTimeout(() => {
  main(ports).then(() => {
    child.kill();
  });
}, 2000);
