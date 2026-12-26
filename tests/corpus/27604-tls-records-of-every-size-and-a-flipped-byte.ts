// TLS records from one byte to the largest record and a stream of several MB, echoed back and compared by digest; then one byte of
// a record is flipped on the wire, and the server gets an error without ever seeing the record's bytes.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as tls from "node:tls";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");

const sizes = [1, 2, 15, 16, 17, 31, 32, 33, 127, 128, 129, 255, 1000, 4096, 8191, 16383, 16384, 16385, 3 * 1024 * 1024 + 7];

function message(n: number, seed: number): Buffer {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + (i >>> 9) + seed) & 255;
  return b;
}

function echo(done: () => void): void {
  const server = tls.createServer({ key, cert }, (c) => {
    c.on("data", (d: Buffer) => {
      c.write(d);
    });
    c.on("end", () => c.end());
  });
  server.listen(0, "127.0.0.1", () => {
    const port = (server.address() as { port: number }).port;
    const sent = createHash("sha256");
    const back = createHash("sha256");
    let at = 0;
    let want = 0;
    let got = 0;

    const s = tls.connect({ port, host: "127.0.0.1", ca, servername: "localhost" }, () => {

      next();
    });
    const next = (): void => {
      const n = sizes[at]!;
      const data = message(n, at);
      at++;
      want += n;
      sent.update(data);
      s.write(data);
    };
    s.on("data", (d: Buffer) => {
      back.update(d);
      got += d.length;
      if (got < want) return;
      if (at < sizes.length) next();
      else s.end();
    });
    s.on("end", () => {
      console.log("echoed", got, sent.digest("hex") === back.digest("hex"));
      server.close(done);
    });
  });
}

function flipped(done: () => void): void {
  let arm = false;
  let failed = false;
  const ends: net.Socket[] = [];
  const server = tls.createServer({ key, cert }, (c) => {
    let text = "";
    c.on("data", (d: Buffer) => {
      text += String(d);
      if (text === "first") {
        arm = true;
        c.write("go");
      }
    });
    c.on("error", () => {
      if (failed) return;
      failed = true;
      console.log("server saw an error; delivered", JSON.stringify(text));
      for (const end of ends) end.destroy();
      server.close();
      proxy.close();
      done();
    });
  });
  const proxy = net.createServer((down) => {
    const up = net.connect((server.address() as { port: number }).port, "127.0.0.1");
    ends.push(down, up);
    down.on("data", (d: Buffer) => {
      if (arm) {
        arm = false;
        const bad = Buffer.from(d);
        bad[bad.length - 1] = bad[bad.length - 1]! ^ 1;
        up.write(bad);
        return;
      }
      up.write(d);
    });
    up.on("data", (d: Buffer) => down.write(d));
    up.on("end", () => down.end());
    down.on("end", () => up.end());
    up.on("error", () => down.destroy());
    down.on("error", () => up.destroy());
  });
  server.listen(0, "127.0.0.1", () => {
    proxy.listen(0, "127.0.0.1", () => {
      const port = (proxy.address() as { port: number }).port;
      const s = tls.connect({ port, host: "127.0.0.1", ca, servername: "localhost" }, () => {
        s.write("first");
      });
      s.on("data", () => {
        s.write("second message, never delivered");
      });
      s.on("error", () => {});
      s.on("end", () => s.end());
    });
  });
}

echo(() => flipped(() => {}));
