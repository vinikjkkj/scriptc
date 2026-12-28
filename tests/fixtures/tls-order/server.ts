// Accepts one connection with the default suites and prints what was negotiated, or "LOST ..." when no handshake
// completes within argv[2] ms (20000).
import * as fs from "node:fs";
import * as tls from "node:tls";

const box = (v: unknown): any => v;

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const server = tls.createServer({ key, cert }, (c) => {
  clearTimeout(lost);
  console.log(box(c).getCipher().name, box(c).getProtocol());
  c.on("data", () => {});
  c.on("end", () => {
    c.end();
    server.close();
  });
});
const ms = Number(process.argv[2] ?? "20000");
const lost = setTimeout(() => {
  console.log("LOST no handshake within", ms);
  server.close();
}, ms);
server.listen(0, "127.0.0.1", () => {
  console.log("PORT", (server.address() as { port: number }).port);
});
