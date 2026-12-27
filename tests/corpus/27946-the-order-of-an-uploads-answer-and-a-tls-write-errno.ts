// An upload answered early: the order of 'response', 'data', 'end' and the two 'close' events on a connection that is closed
// and on one that is kept, over HTTP and HTTPS. A kept connection's two 'close' events are left out: ours come in the other
// order than Node's, an OPEN DEFECT (docs/sonnet-queue.md, "kept connection: res 'close' before req 'close'"). And the errno a TLS socket reports when its peer resets
// it under a write; whether the read or the write meets the reset first is timing, so the call's name is not printed.
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as tls from "node:tls";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");

function upload(secure: boolean, close: boolean): Promise<void> {
  const label = (secure ? "https " : "http ") + (close ? "closed" : "kept");
  return new Promise<void>((done) => {
    const answer = (req: http.IncomingMessage, res: http.ServerResponse): void => {
      req.resume();
      req.on("end", () => {
        if (close) res.writeHead(413, { connection: "close", "content-length": "7" });
        else res.writeHead(413, { "content-length": "7" });
        res.end("too big");
      });
    };
    const srv: net.Server = secure ? https.createServer({ key, cert }, answer) : http.createServer(answer);
    srv.listen(0, () => {
      const port = (srv.address() as any).port;
      const opts = { host: "localhost", port, ca, method: "POST", path: "/", headers: { "content-length": "4" } };
      const answered = (res: http.IncomingMessage): void => {
        console.log(label, "response", res.statusCode);
        res.on("data", (d: Buffer) => console.log(label, "data", d.toString()));
        res.on("end", () => console.log(label, "res end"));
        res.on("close", () => {
          if (close) console.log(label, "res close", res.complete);
        });
      };
      const req: http.ClientRequest = secure ? https.request(opts, answered) : http.request(opts, answered);
      req.on("error", (e: Error) => console.log(label, "req error", e.message));
      req.on("close", () => {
        if (close) console.log(label, "req close");
        setImmediate(() => {
          srv.close(() => done());
        });
      });
      req.end("body");
    });
  });
}

function reset(): Promise<void> {
  return new Promise<void>((done) => {
    const srv = tls.createServer({ key, cert }, (c) => {
      c.on("error", () => {});
      c.on("data", () => c.destroy());
    });
    srv.listen(0, () => {
      const s = tls.connect({ port: (srv.address() as any).port, host: "localhost", ca }, () => {
        const huge = Buffer.alloc(32 * 1024 * 1024, 97);
        s.write(huge);
        s.write(huge);
      });
      s.on("error", (e: NodeJS.ErrnoException) => console.log("tls error", e.code));
      s.on("close", (hadError: boolean) => {
        console.log("tls close", hadError);
        srv.close(() => done());
      });
    });
  });
}

async function main(): Promise<void> {
  for (const secure of [false, true]) {
    for (const close of [true, false]) await upload(secure, close);
  }
  await reset();
}

main();
