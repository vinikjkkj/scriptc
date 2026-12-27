import { readFileSync } from "node:fs";
import https from "node:https";
import tls from "node:tls";

const pem = (name) => readFileSync(`tests/fixtures/server/certs/${name}.pem`);
const options = { key: pem("localhost-key"), cert: pem("localhost"), ciphers: "TLS_CHACHA20_POLY1305_SHA256", honorCipherOrder: true, minVersion: "TLSv1.3" };
const bodies = new Map();
const web = https.createServer(options, (req, res) => {
  req.on("data", () => {});
  req.on("end", () => {
    const n = Number(req.url.slice(1));
    if (!bodies.has(n)) bodies.set(n, Buffer.alloc(n, 7));
    res.writeHead(200, { "content-length": n });
    res.end(bodies.get(n));
  });
});
const echo = tls.createServer(options, (s) => {
  s.on("error", () => {});
  s.on("data", (d) => s.write(d));
});
web.listen(0, "127.0.0.1", () => echo.listen(0, "127.0.0.1", () => console.log("PORT", web.address().port, echo.address().port)));
