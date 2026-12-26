// The Node end of tls-gcm-peers.test.ts, with the version and suite forced. usage:
//   node peer.mjs server <version> <suite>            an echo server: prints "PORT n", then "SUITE name" per connection
//   node peer.mjs client <version> <suite> <port>     runs client.ts's exchange and prints "SUITE name" and the result
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import tls from "node:tls";

const [role, version, ciphers, port] = process.argv.slice(2);
const pem = (name) => readFileSync(`tests/fixtures/server/certs/${name}.pem`);
const forced = { minVersion: version, maxVersion: version, ciphers };

if (role === "server") {
  const server = tls.createServer({ ...forced, key: pem("localhost-key"), cert: pem("localhost") }, (c) => {
    console.log("SUITE", c.getCipher().standardName);
    c.on("data", (d) => c.write(d));
    c.on("end", () => {
      c.end();
      server.close();
    });
  });
  server.listen(0, "127.0.0.1", () => console.log("PORT", server.address().port));
} else {
  const sizes = [1, 16, 17, 129, 1000, 16384, 16385, 3 * 1024 * 1024 + 7];
  const sent = createHash("sha256");
  const back = createHash("sha256");
  let at = 0;
  let want = 0;
  let got = 0;
  const next = () => {
    const n = sizes[at++];
    const data = Buffer.alloc(n, (n * 7) & 255);
    want += n;
    sent.update(data);
    s.write(data);
  };
  const s = tls.connect({ ...forced, port: Number(port), host: "127.0.0.1", ca: pem("ca"), servername: "localhost" }, () => {
    console.log("SUITE", s.getCipher().standardName);
    next();
  });
  s.on("data", (d) => {
    back.update(d);
    got += d.length;
    if (got < want) return;
    if (at < sizes.length) next();
    else s.end();
  });
  s.on("end", () => console.log("echoed", got, sent.digest("hex") === back.digest("hex")));
}
