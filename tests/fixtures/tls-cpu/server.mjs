import { readFileSync } from "node:fs";
import https from "node:https";

const ciphers = process.argv[2];
const pem = (name) => readFileSync(`tests/fixtures/server/certs/${name}.pem`);
const bodies = new Map();
const server = https.createServer({ key: pem("localhost-key"), cert: pem("localhost"), ciphers, honorCipherOrder: true, minVersion: "TLSv1.3" }, (req, res) => {
  const n = Number(req.url.slice(1));
  if (!bodies.has(n)) bodies.set(n, Buffer.alloc(n, 7));
  res.writeHead(200, { "content-length": n });
  res.end(bodies.get(n));
});
server.on("secureConnection", (s) => process.stdout.write(`SUITE ${s.getCipher().name}\n`));
server.listen(0, "127.0.0.1", () => console.log("PORT", server.address().port));
