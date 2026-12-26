// https.request uploads on a fresh connection, a Buffer body and a piped stream: each arrives byte for byte.
import * as fs from "node:fs";
import * as https from "node:https";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");

const parts: string[] = [];
for (let i = 0; i < 700000; i++) parts.push(String(i));
const body = Buffer.from(parts.join(";"));
const sha = createHash("sha256").update(body).digest("hex");

const server = https.createServer({ key, cert }, (req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => { chunks.push(c); });
  req.on("end", () => {
    const got = Buffer.concat(chunks);
    const same = createHash("sha256").update(got).digest("hex") === sha;
    console.log(req.url, got.length, same ? "intact" : "DAMAGED");
    res.end("ok");
  });
});

server.listen(0, () => {
  const port = (server.address() as { port: number }).port;
  const send = (path: string, stream: boolean, next: () => void) => {
    const req = https.request({ host: "localhost", port, path, method: "POST", ca, headers: { "content-length": String(body.length) } }, (res) => {
      res.on("data", (d: Buffer) => {});
      res.on("end", () => next());
    });
    req.on("error", (e) => console.log(path, "error", e.message));
    if (!stream) req.end(body);
    else {
      let at = 0;
      const source = new Readable({
        read() {
          if (at >= body.length) { this.push(null); return; }
          this.push(body.subarray(at, at + 4000));
          at += 4000;
        },
      });
      source.pipe(req);
    }
  };
  let round = 0;
  const run = () => {
    if (round === 3) { server.close(); return; }
    round++;
    send("/buffer", false, () => send("/stream", true, run));
  };
  run();
});
