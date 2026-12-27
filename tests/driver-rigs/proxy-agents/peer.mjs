// Node's side of a probe: a TLS and a plain target (media and ws), an HTTP proxy (CONNECT and absolute-form) and a
// SOCKS5 proxy. usage: node peer.mjs <https|http|socks> <command> [args...]
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { WebSocketServer } from "./m7/node_modules/ws/wrapper.mjs";

const certs = mkdtempSync(join(tmpdir(), "agents-"));
const caFile = join(certs, "ca.pem");
const keyFile = join(certs, "key.pem");
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-keyout", keyFile, "-out", caFile,
  "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], { stdio: "pipe" });
const [kind, exe, ...args] = process.argv.slice(2);
const accepted = [];
const dialed = new Set();
let tunnels = 0;
const media = (req, res) => {
  let got = 0;
  req.on("data", (c) => (got += c.length));
  req.on("end", () => res.end(req.method === "POST" ? "got " + got : Buffer.alloc(1 << 20, 7)));
};
const target = kind === "http" ? http.createServer(media) : https.createServer({ key: readFileSync(keyFile), cert: readFileSync(caFile) }, media);
const wss = new WebSocketServer({ server: target });
wss.on("connection", (ws) => ws.on("message", (m) => ws.send("echo " + m)));
target.on("connection", (s) => accepted.push(s.remotePort));
const dial = (port, host, ready) => {
  const up = net.connect(port, host, () => {
    dialed.add(up.localPort);
    tunnels++;
    ready(up);
  });
  return up;
};
const pipe = (a, b) => {
  a.on("error", () => b.destroy());
  b.on("error", () => a.destroy());
  a.pipe(b);
  b.pipe(a);
};
const proxy = http.createServer((req, res) => {
  const url = new URL(req.url, "http://invalid");
  const up = dial(Number(url.port), "127.0.0.1", () => {});
  const out = http.request({ createConnection: () => up, path: url.pathname, method: req.method, headers: req.headers }, (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  req.pipe(out);
});
proxy.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://invalid");
  dial(Number(url.port), "127.0.0.1", (up) => {
    let text = req.method + " " + url.pathname + " HTTP/1.1\r\n";
    for (let i = 0; i < req.rawHeaders.length; i += 2) text += req.rawHeaders[i] + ": " + req.rawHeaders[i + 1] + "\r\n";
    up.write(text + "\r\n");
    up.write(head);
    pipe(socket, up);
  });
});
proxy.on("connect", (req, socket, head) => {
  const [, port] = req.url.split(":");
  dial(Number(port), "127.0.0.1", (up) => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    up.write(head);
    pipe(socket, up);
  });
});
const socks = net.createServer((socket) => {
  let buffer = Buffer.alloc(0);
  let greeted = false;
  const read = (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (!greeted) {
      if (buffer.length < 2 || buffer.length < 2 + buffer[1]) return;
      buffer = buffer.subarray(2 + buffer[1]);
      greeted = true;
      socket.write(Buffer.from([5, 0]));
    }
    if (buffer.length < 7) return;
    const length = buffer[3] === 1 ? 4 : buffer[3] === 4 ? 16 : buffer[4] + 1;
    if (buffer.length < 4 + length + 2) return;
    const port = buffer.readUInt16BE(4 + length);
    socket.off("data", read);
    socket.pause();
    dial(port, "127.0.0.1", (up) => {
      socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
      pipe(socket, up);
      socket.resume();
    });
  };
  socket.on("data", read);
});
const listen = (s) => new Promise((done) => s.listen(0, "127.0.0.1", () => done(s.address().port)));
const port = await listen(target);
const proxyPort = await listen(kind === "socks" ? socks : proxy);
const child = spawn(exe, args, {
  env: {
    ...process.env,
    T_PORT: String(port),
    T_PROXY: (kind === "socks" ? "socks5://127.0.0.1:" : "http://127.0.0.1:") + proxyPort,
    NODE_EXTRA_CA_CERTS: caFile,
    SCRIPTC_RC_AUDIT: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let out = "";
child.stdout.on("data", (c) => (out += c));
child.stderr.on("data", (c) => (out += c));
const timer = setTimeout(() => child.kill(), 90000);
child.on("exit", (code, signal) => {
  clearTimeout(timer);
  process.stdout.write(out.replaceAll("\r", ""));
  console.log("exit " + (code ?? signal) + ", through proxy " + (tunnels > 0) + ", direct " + accepted.filter((p) => !dialed.has(p)).length);
  process.exit(0);
});
