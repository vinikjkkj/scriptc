// The Node end of tls-cipher-order.test.ts. usage:
//   node peer.mjs server <maxVersion> [ms]     one connection: prints "PORT n", then the suite and version, or "LOST ..."
//                                              when no handshake completes within ms (20000)
//   node peer.mjs client <maxVersion> <port>   prints the suite and version it negotiated
//   node peer.mjs hello                        prints "PORT n", then the suite ids of one ClientHello
import { readFileSync } from "node:fs";
import net from "node:net";
import tls from "node:tls";

const [role, maxVersion, port] = process.argv.slice(2);
const pem = (name) => readFileSync(`tests/fixtures/server/certs/${name}.pem`);

if (role === "server") {
  const server = tls.createServer({ maxVersion, key: pem("localhost-key"), cert: pem("localhost") }, (c) => {
    clearTimeout(lost);
    console.log(c.getCipher().name, c.getProtocol());
    c.on("data", () => {});
    c.on("end", () => {
      c.end();
      server.close();
    });
  });
  server.on("tlsClientError", (e) => console.log("tlsClientError", e.code ?? e.message));
  const ms = Number(port ?? 20000);
  const lost = setTimeout(() => {
    console.log("LOST no handshake within", ms);
    server.close();
  }, ms);
  server.listen(0, "127.0.0.1", () => console.log("PORT", server.address().port));
} else if (role === "client") {
  const s = tls.connect({ maxVersion, port: Number(port), host: "127.0.0.1", ca: pem("ca"), servername: "localhost" }, () => {
    console.log(s.getCipher().name, s.getProtocol());
    s.end();
  });
  s.on("data", () => {});
} else {
  const server = net.createServer((c) => {
    c.once("data", (d) => {
      let p = 5 + 4 + 2 + 32;
      p += 1 + d[p];
      const n = d.readUInt16BE(p);
      const ids = [];
      for (let i = 2; i < n + 2; i += 2) ids.push(d.readUInt16BE(p + i).toString(16).padStart(4, "0"));
      console.log("HELLO", ids.join(" "));
      c.destroy();
      server.close();
    });
  });
  server.listen(0, "127.0.0.1", () => console.log("PORT", server.address().port));
}
