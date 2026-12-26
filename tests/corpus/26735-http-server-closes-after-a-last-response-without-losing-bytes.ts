// What the server's side of a connection does around its last response: keep-alive, pipelined requests, a slow reader of a
// large last body (no byte may be lost by the close), Connection: close from either side, and HTTP/1.0.
import * as http from "node:http";
import * as https from "node:https";
import * as tls from "node:tls";
import * as fs from "node:fs";
import * as path from "node:path";
import { connect } from "node:net";
import type { Socket } from "node:net";

const BIG = 6 * 1024 * 1024;
const big = Buffer.alloc(BIG, "z");
const socks: Socket[] = [];
let closed = 0;
let seen: string[] = [];
const srv = http.createServer((q, s) => {
  seen.push(q.url ?? "");
  if (q.url === "/big") { s.setHeader("Connection", "close"); s.end(big); return; }
  if (q.url === "/bigkeep") { s.end(big); return; }
  if (q.url === "/bigparts") {
    s.setHeader("Connection", "close");
    for (let i = 0; i < 6; i++) s.write(big.subarray(0, 1024 * 1024));
    s.end("tail");
    return;
  }
  if (q.url === "/bye") s.setHeader("Connection", "close");
  s.end("re " + q.url);
});
srv.on("connection", (s: Socket) => { socks.push(s); s.on("close", () => { closed++; }); });

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const req = (path: string, extra = "", version = "1.1") => "GET " + path + " HTTP/" + version + "\r\nHost: x\r\n" + extra + "\r\n";

/* writes the bytes, reads nothing for `pause` ms, then reads to the end or for 400 ms of silence */
function talk(port: number, wire: string, pause: number): Promise<{ got: number; text: string; ended: boolean }> {
  return new Promise((done) => {
    let got = 0;
    let text = "";
    let ended = false;
    let quiet: any = null;
    const c = connect(port, "127.0.0.1", () => { c.write(wire); });
    c.pause();
    const finish = () => { clearTimeout(quiet); c.destroy(); done({ got, text, ended }); };
    setTimeout(() => {
      quiet = setTimeout(finish, 1500);
      c.on("data", (d: Buffer) => {
        got += d.length;
        if (text.length < 2000) text += d.toString().slice(0, 2000);
        clearTimeout(quiet);
        quiet = setTimeout(finish, 1500);
      });
      c.on("end", () => { ended = true; finish(); });
      c.resume();
    }, pause);
  });
}
const lines = (t: string) => t.split("\r\n").filter((l) => !l.startsWith("Date:") && !l.startsWith("Content-Length:")).join("|");

async function one(port: number, label: string, wire: string, pause = 0): Promise<void> {
  seen = [];
  const before = closed;
  const r = await talk(port, wire, pause);
  await sleep(100);
  if (r.got < 1500) console.log(label, "ended", r.ended, "served", seen.join(","), lines(r.text));
  else console.log(label, "ended", r.ended, "served", seen.join(","), "body bytes", r.got - r.text.indexOf("\r\n\r\n") - 4);
  console.log(label, "server closed", closed - before >= 1);
}

async function main(port: number): Promise<void> {
  await one(port, "keep-alive", req("/a"));
  await one(port, "pipelined, second closes", req("/a") + req("/b", "Connection: close\r\n"));
  await one(port, "response says close, another follows", req("/bye") + req("/b"));
  await one(port, "HTTP/1.0", req("/a", "", "1.0"));
  await one(port, "slow reader, close", req("/big"), 300);
  await one(port, "slow reader, request close", req("/bigkeep", "Connection: close\r\n"), 300);
  await one(port, "slow reader, written in parts", req("/bigparts"), 300);
  await one(port, "slow reader, keep-alive", req("/bigkeep"), 300);
  await one(port, "slow reader, pipelined then close", req("/bigkeep") + req("/bye"), 300);

  /* two requests one after the other on one connection */
  seen = [];
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const before = socks.length;
  for (const path of ["/a", "/b", "/c"]) {
    await new Promise<void>((done) => {
      http.get({ host: "127.0.0.1", port, path, agent }, (res) => {
        res.on("data", () => {});
        res.on("end", () => { setTimeout(done, 10); });
      });
    });
  }
  console.log("agent served", seen.join(","), "connections", socks.length - before);
  agent.destroy();
}

/* the same last body over TLS: the close may not overtake what the TLS layer still holds */
const certs = path.join(process.cwd(), "tests", "fixtures", "server", "certs");
const secure = https.createServer(
  { key: fs.readFileSync(path.join(certs, "localhost-key.pem"), "utf8"), cert: fs.readFileSync(path.join(certs, "localhost.pem"), "utf8") },
  (q, s) => { s.setHeader("Connection", "close"); s.end(big); },
);

function overTls(port: number): Promise<void> {
  return new Promise((done) => {
    let got = 0;
    let head = -1;
    const c = tls.connect({ port, host: "127.0.0.1", rejectUnauthorized: false }, () => {
      c.write(req("/big"));
      c.pause();
      setTimeout(() => {
        c.on("data", (d: Buffer) => {
          if (head < 0) head = d.toString().indexOf("\r\n\r\n") + 4;
          got += d.length;
        });
        c.on("end", () => { console.log("slow reader over TLS, body bytes", got - head); c.destroy(); done(); });
        c.resume();
      }, 300);
    });
  });
}

srv.listen(0, "127.0.0.1", () => {
  const port = (srv.address() as { port: number }).port;
  main(port).then(() => {
    srv.close();
    secure.listen(0, "127.0.0.1", () => {
      overTls((secure.address() as { port: number }).port).then(() => {
        secure.close();
        console.log("done");
      });
    });
  });
});
