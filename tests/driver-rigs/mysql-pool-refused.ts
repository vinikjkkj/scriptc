// Probe: zapo's own media uploader, through an http.Agent proxy, against a Node server that refuses the upload.
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { WaMediaTransferClient } from "zapo-js";
import { HttpsProxyAgent } from "https-proxy-agent";
import { SocksProxyAgent } from "socks-proxy-agent";

const serverSource = `
const net = require("node:net");
const tls = require("node:tls");
const key = "-----BEGIN EC PRIVATE KEY-----\\nMHcCAQEEIBRbyFqnFoJ1Ptp+e85J1kZdfXOgZC3AVhuknG4vCdFHoAoGCCqGSM49\\nAwEHoUQDQgAE+Q5kA/xmP5NAsE5Iry7b3M6+2R+EDlMjYYAfGy8tY+Bm1NbM/MS8\\nrX5FWa5axU0LtFgID7zztcQs9kF18ACXrA==\\n-----END EC PRIVATE KEY-----\\n";
const cert = "-----BEGIN CERTIFICATE-----\\nMIIB0jCCAXigAwIBAgIUQ5nO7P8omev2Wtrf+4VkXVcHca8wCgYIKoZIzj0EAwIw\\nGzEZMBcGA1UEAwwQdHNuYXRpdmUgdGVzdCBDQTAgFw0yNjA3MTYyMDM3MDhaGA8y\\nMTI2MDYyMjIwMzcwOFowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0C\\nAQYIKoZIzj0DAQcDQgAE+Q5kA/xmP5NAsE5Iry7b3M6+2R+EDlMjYYAfGy8tY+Bm\\n1NbM/MS8rX5FWa5axU0LtFgID7zztcQs9kF18ACXrKOBnjCBmzAJBgNVHRMEAjAA\\nMAsGA1UdDwQEAwIFoDATBgNVHSUEDDAKBggrBgEFBQcDATAsBgNVHREEJTAjggls\\nb2NhbGhvc3SHBH8AAAGHEAAAAAAAAAAAAAAAAAAAAAEwHQYDVR0OBBYEFEd3Olw5\\nl3MYObGKBheMvKX+obJeMB8GA1UdIwQYMBaAFPshJbeBgppdQm5lhrY6sPogFlsF\\nMAoGCCqGSM49BAMCA0gAMEUCIQCP7PdVl7Ypk341DahJ0clD8EyY20r3s2qgXI+l\\n56OBTwIga88H3XE/9nagiF1pNHG6LtP6cnykORufpW8/KKi9hm8=\\n-----END CERTIFICATE-----\\n";
const ports = {};
const https = require("node:https");
let next = 39500;
for (const status of [413, 403]) {
  for (const close of [true, false]) {
    for (const old of [false, true]) {
      const options = old ? { key, cert, maxVersion: "TLSv1.2" } : { key, cert };
      https.createServer(options, (req, res) => {
        // the whole answer at once, then the upload is read to its end: a reset would be lost inside the proxy, Node's too
        res.writeHead(status, close ? { connection: "close", "content-length": "7" } : { "content-length": "7" });
        res.write("too big");
        req.on("error", () => {});
        res.on("error", () => {});
        req.on("end", () => res.end());
        req.resume();
      }).listen(next++, "127.0.0.1");
    }
  }
}
const net2 = require("node:net");
// HTTP CONNECT proxy
net2.createServer((c) => {
  c.on("error", () => {});
  c.once("data", (d) => {
    const m = /^CONNECT ([^: ]+):([0-9]+) /.exec(d.toString("latin1"));
    if (!m) return c.destroy();
    process.stdout.write("tunnel connect\\n");
    const u = net2.connect(Number(m[2]), m[1], () => {
      c.write("HTTP/1.1 200 Connection established\\r\\n\\r\\n");
      c.pipe(u);
      u.pipe(c);
    });
    u.on("error", () => { c.unpipe(u); c.end(); c.resume(); });
    c.on("error", () => u.destroy());
  });
}).listen(39600, "127.0.0.1");
// SOCKS5 proxy, no authentication, CONNECT only
net2.createServer((c) => {
  c.on("error", () => {});
  c.once("data", () => {
    c.write(Buffer.from([5, 0]));
    c.once("data", (d) => {
      let host;
      let at;
      if (d[3] === 1) {
        host = d[4] + "." + d[5] + "." + d[6] + "." + d[7];
        at = 8;
      } else {
        host = d.toString("latin1", 5, 5 + d[4]);
        at = 5 + d[4];
      }
      process.stdout.write("tunnel socks\\n");
      const u = net2.connect(d.readUInt16BE(at), host, () => {
        c.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
        c.pipe(u);
        u.pipe(c);
      });
      u.on("error", () => { c.unpipe(u); c.end(); c.resume(); });
      c.on("error", () => u.destroy());
    });
  });
}).listen(39601, "127.0.0.1");
setTimeout(() => process.exit(0), 300000);
`;

// https-proxy-agent verifies the target with the request's options; Node's Agent copies agent.options over them
function connectAgent(): HttpsProxyAgent<string> {
  const options = { keepAlive: true };
  const agent = new HttpsProxyAgent<string>("http://127.0.0.1:39600", options);
  agent.options.rejectUnauthorized = false;
  return agent;
}

function socksAgent(): SocksProxyAgent {
  const options = { keepAlive: true };
  const agent = new SocksProxyAgent("socks5://127.0.0.1:39601", options);
  agent.options.rejectUnauthorized = false;
  return agent;
}

async function one(label: string, port: number, piped: boolean, via: string): Promise<void> {
  const agent = via === "connect" ? connectAgent() : socksAgent();
  const client = new WaMediaTransferClient({});
  const bytes = Buffer.alloc(16 * 1024 * 1024, 97);
  let sent = 0;
  const source = new Readable({
    read() {
      if (sent >= bytes.length) {
        this.push(null);
        return;
      }
      const chunk = bytes.subarray(sent, sent + 65536);
      sent += chunk.length;
      this.push(chunk);
    },
  });
  try {
    const result = await client.uploadStream({
      url: "https://127.0.0.1:" + port + "/",
      body: piped ? source : bytes,
      contentLength: bytes.length,
      contentType: "application/octet-stream",
      agent,
      timeoutMs: 30000,
    });
    console.log(label, "status", result.status, result.ok);
    const text = await client.readResponseBytes(result);
    console.log(label, "body", Buffer.from(text).toString());
  } catch (e) {
    console.log(label, "failed", (e as Error).message);
  }
}

async function main(): Promise<void> {
  for (const via of ["connect", "socks"]) {
    let port = 39500;
    for (const status of [413, 403]) {
      for (const close of ["close", "keep"]) {
        for (const tlsv of ["1.3", "1.2"]) {
          for (const piped of [false, true]) {
            const label = via + " " + status + " " + close + " " + tlsv + (piped ? " stream" : " buffer");
            console.error("lab case", label);
            const before = served.connect + served.socks;
            await one(label, port, piped, via);
            await new Promise<void>((done) => setTimeout(done, 50));
            console.log(label, "tunnels", served.connect + served.socks - before);
          }
          port++;
        }
      }
    }
  }
  console.log("proxies served connect", served.connect, "socks", served.socks);
  console.log("done");
  child.kill();
  setTimeout(() => process.exit(0), 200);
}

const child = spawn("node", ["-e", serverSource], { stdio: ["ignore", "pipe", "inherit"] });
// what the proxies say they served: a cell that went past its proxy shows 0 tunnels
const served = { connect: 0, socks: 0 };
let pending = "";
child.stdout!.on("data", (d: Buffer) => {
  pending += d.toString();
  const lines = pending.split("\n");
  pending = lines.pop()!;
  for (const l of lines) {
    if (l === "tunnel connect") served.connect++;
    if (l === "tunnel socks") served.socks++;
  }
});
setTimeout(() => {
  main();
}, 2000);
