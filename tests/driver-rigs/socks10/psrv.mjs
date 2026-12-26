// psrv.mjs <client...>: two https targets (with ws) and a SOCKS5 proxy that counts what it is asked for. BIND is the
// address the proxy answers a CONNECT with: real proxies send either a concrete one or 0.0.0.0.
import { createServer as httpsServer } from "node:https";
import { createServer as tcpServer, connect } from "node:net";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { WebSocketServer } from "ws";

const bind = (process.env.BIND ?? "127.0.0.1").split(".").map(Number);
const stats = { tls: 0, tcpSocks: 0, socks: 0 };
const tls = { key: readFileSync(process.env.TLS_KEY), cert: readFileSync(process.env.TLS_CERT) };

function target() {
  const s = httpsServer(tls, (req, res) => res.end("page " + req.url));
  s.on("secureConnection", () => stats.tls++);
  s.on("tlsClientError", () => {});
  new WebSocketServer({ server: s }).on("connection", (p) => p.on("message", (m) => p.send(String(m).toUpperCase())));
  return new Promise((r) => s.listen(0, "127.0.0.1", () => r(s)));
}

function tunnel(client, port) {
  const up = connect(port, "127.0.0.1", () => {
    client.write(Buffer.from([5, 0, 0, 1, ...bind, 0, 0]));
    client.pipe(up);
    up.pipe(client);
  });
  up.on("error", () => client.destroy());
  client.on("error", () => up.destroy());
  client.on("close", () => up.destroy());
}

const a = await target();
const b = await target();
const socks = tcpServer((c) => {
  stats.tcpSocks++;
  c.on("error", () => {});
  let step = 0;
  let buf = Buffer.alloc(0);
  const onData = (d) => {
    buf = Buffer.concat([buf, d]);
    if (step === 0 && buf.length >= 2 + buf[1]) {
      buf = buf.subarray(2 + buf[1]);
      step = 1;
      c.write(Buffer.from([5, 0]));
    }
    if (step === 1 && buf.length >= 5) {
      const n = buf[3] === 1 ? 10 : buf[3] === 4 ? 22 : 7 + buf[4];
      if (buf.length < n) return;
      stats.socks++;
      step = 2;
      c.removeListener("data", onData);
      tunnel(c, buf.readUInt16BE(n - 2));
    }
  };
  c.on("data", onData);
});
await new Promise((r) => socks.listen(0, "127.0.0.1", r));
const [exe, ...args] = process.argv.slice(2);
const env = { ...process.env, PORT_A: String(a.address().port), PORT_B: String(b.address().port), SOCKS: String(socks.address().port) };
const child = spawn(exe, args, { stdio: "inherit", env });
const limit = setTimeout(() => child.kill("SIGKILL"), 120000);
child.on("exit", (code, signal) => {
  clearTimeout(limit);
  console.log(JSON.stringify(stats), "client exit", code ?? signal);
  process.exit(0);
});
