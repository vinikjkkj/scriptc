// Over TLS: a head, its chunk framing and the terminator leave as one write; writeHead() alone sends nothing, and each write() arrives at once.
import { readFileSync } from "node:fs";
import * as https from "node:https";

const key = readFileSync("tests/fixtures/server/certs/localhost-key.pem", "utf8");
const cert = readFileSync("tests/fixtures/server/certs/localhost.pem", "utf8");
let released = false;
let received: () => void = () => {};

const server = https.createServer({ key, cert }, (req, res) => {
  released = false;
  res.writeHead(200, { "X-Case": req.url ?? "/" });
  if (req.url === "/stream") {
    received = () => {
      received = () => {};
      released = true;
      res.end("two");
    };
    res.write("one,");
    return;
  }
  setTimeout(() => {
    released = true;
    res.end("x".repeat(req.url === "/big" ? 200000 : 5));
  }, 100);
});

const paths = ["/end", "/stream", "/big"];

function next(i: number): void {
  if (i === paths.length) {
    server.close();
    return;
  }
  const path = paths[i]!;
  received = () => {};
  const port = server.address()!.port;
  const r = https.request({ host: "localhost", port, path, method: "GET", rejectUnauthorized: false }, (res) => {
    const early = !released;
    let body = "";
    res.setEncoding("utf8");
    res.on("data", (c: Buffer) => {
      body += c.toString();
      received();
    });
    res.on("end", () => {
      console.log(path, res.statusCode, res.headers["x-case"], early ? "before end" : "after end", body.length, body.slice(0, 8));
      next(i + 1);
    });
  });
  r.end();
}

server.listen(0, () => next(0));
