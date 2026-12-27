// Probe: zapo's own media uploader against a Node server that refuses the upload, in a process of its own.
import * as https from "node:https";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { WaMediaTransferClient } from "zapo-js";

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
        res.writeHead(status, close ? { connection: "close", "content-length": "7" } : { "content-length": "7" });
        res.end("too big");
      }).listen(next++, "127.0.0.1");
    }
  }
}
setTimeout(() => process.exit(0), 120000);
`;

async function one(label: string, port: number, piped: boolean): Promise<void> {
  const agent = new https.Agent({ keepAlive: true, rejectUnauthorized: false });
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
  agent.destroy();
}

async function main(): Promise<void> {
  let port = 39500;
  for (const status of [413, 403]) {
    for (const close of ["close", "keep"]) {
      for (const tlsv of ["1.3", "1.2"]) {
        for (const piped of [false, true]) {
          const label = status + " " + close + " " + tlsv + (piped ? " stream" : " buffer");
          console.error("lab case", label);
          await one(label, port, piped);
        }
        port++;
      }
    }
  }
  console.log("done");
  child.kill();
  setTimeout(() => process.exit(0), 200);
}

const child = spawn("node", ["-e", serverSource], { stdio: "ignore" });
setTimeout(() => {
  main();
}, 2000);
