// The Node ends of tls-batch.test.ts: a TLS server that starts reading late and answers with the length and hash of what it got, and a
// CONNECT proxy that runs inside TLS, so the client's TLS goes through a TLS layer. Prints "PORT <server> <proxy>".
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import net from "node:net";
import tls from "node:tls";

const pem = (name) => readFileSync(`tests/fixtures/server/certs/${name}.pem`);
const options = { key: pem("localhost-key"), cert: pem("localhost"), allowHalfOpen: true };
const server = tls.createServer(options, (s) => {
  const hash = createHash("sha256");
  let n = 0;
  s.pause();
  setTimeout(() => s.resume(), 300);
  s.on("data", (d) => {
    n += d.length;
    hash.update(d);
    /* all of client.ts's sizes: the answer goes while the client's side is still open */
    if (n === 5198313) s.end(`${n} ${hash.digest("hex")}`);
  });
  s.on("error", (e) => console.error(e.code));
});
const proxy = net.createServer((c) => {
  c.once("data", (head) => {
    const port = Number(/:(\d+) /.exec(head.toString())[1]);
    const up = net.connect(port, "127.0.0.1", () => {
      c.write("HTTP/1.1 200 OK\r\n\r\n");
      c.pipe(up).pipe(c);
    });
    up.on("error", () => c.destroy());
  });
  c.on("error", () => {});
});
server.listen(0, "127.0.0.1", () => proxy.listen(0, "127.0.0.1", () => console.log("PORT", server.address().port, proxy.address().port)));
