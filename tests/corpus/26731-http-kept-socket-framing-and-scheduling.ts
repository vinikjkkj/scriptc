// A kept socket across bodies, bodiless answers, a server that closes it, fifo and lifo; HEAD and 204 are a head only.
import * as http from "node:http";
import { connect } from "node:net";
import type { Socket } from "node:net";

let closed = 0;
const socks: Socket[] = [];
const srv = http.createServer((q, s) => {
  const n = socks.indexOf(q.socket) + 1;
  if (q.url === "/nocontent") { s.statusCode = 204; s.end(); return; }
  if (q.url === "/chunked") { s.write("a"); s.write("b"); s.end("c"); return; }
  if (q.url === "/hint") s.setHeader("Keep-Alive", "timeout=1");
  let body = "";
  q.on("data", (d: Buffer) => { body += d.toString(); });
  q.on("end", () => { s.end("on " + n + " " + body); });
});
srv.on("connection", (s: Socket) => { socks.push(s); s.on("close", () => { closed++; }); });

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function call(port: number, agent: http.Agent, path: string, method: string, data?: string): Promise<string> {
  return new Promise((done) => {
    let out = "";
    const r = http.request({ host: "127.0.0.1", port, path, method, agent }, (res) => {
      res.on("data", (d: Buffer) => { out += d.toString(); });
      res.on("end", () => { out = res.statusCode + " " + out; });
    });
    r.on("error", (e: any) => { done("error " + e.code); });
    r.on("close", () => { setTimeout(() => done(path + " " + out + (r.reusedSocket ? " (reused)" : "")), 5); });
    if (data !== undefined) r.write(data);
    r.end();
  });
}

/* the bytes on the wire: a HEAD or 204 answer is a head and nothing else */
function raw(port: number, method: string, path: string): Promise<string> {
  return new Promise((done) => {
    let got = "";
    const c = connect(port, "127.0.0.1", () => { c.write(method + " " + path + " HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"); });
    c.on("data", (d: Buffer) => { got += d.toString(); });
    c.on("close", () => done(got.split("\r\n").filter((l) => !l.startsWith("Date:")).join("|")));
  });
}

/* a last response closes the server's socket without waiting for the peer's FIN: this client never reads, so never ends */
async function unread(port: number): Promise<void> {
  const before = closed;
  const c = connect(port, "127.0.0.1", () => { c.write("GET /h HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"); });
  c.pause();
  await sleep(300);
  console.log("unread client, server closed", closed - before);
  c.destroy();
}

async function main(port: number): Promise<void> {
  console.log(await raw(port, "HEAD", "/h"));
  console.log(await raw(port, "GET", "/nocontent"));
  await sleep(100);
  await unread(port);
  await sleep(100);
  socks.length = 0;
  closed = 0;
  const a = new http.Agent({ keepAlive: true, keepAliveMsecs: 2000 });
  console.log(await call(port, a, "/p", "POST", "hello"));
  console.log(await call(port, a, "/nocontent", "GET"));
  console.log(await call(port, a, "/chunked", "GET"));
  console.log(await call(port, a, "/h", "HEAD"));
  console.log(await call(port, a, "/p2", "PUT", "x"));

  // the server closes the idle socket
  srv.keepAliveTimeout = 30;
  console.log(await call(port, a, "/short", "GET"));
  await sleep(1300);
  console.log(await call(port, a, "/after", "GET"));
  srv.keepAliveTimeout = 5000;

  for (const scheduling of ["fifo", "lifo"] as const) {
    const s = new http.Agent({ keepAlive: true, scheduling });
    console.log((await Promise.all([call(port, s, "/x", "GET"), call(port, s, "/y", "GET")])).join(" ; "));
    console.log(scheduling, await call(port, s, "/z1", "GET"));
    console.log(scheduling, await call(port, s, "/z2", "GET"));
    s.destroy();
  }
  await sleep(100);
  console.log("closed", closed);
  a.destroy();
  await sleep(100);
  console.log("closed", closed);
  const left = new http.Agent({ keepAlive: true });
  console.log(await call(port, left, "/last", "GET"));
}

srv.listen(0, "127.0.0.1", () => {
  const port = (srv.address() as { port: number }).port;
  main(port).then(() => {
    srv.close();
    console.log("done");
  });
});
