// HTTP pipelining on a server: each request reaches the handler as it arrives, answered or not the one before; the answers
// go out in request order. Nothing after a request that said it was the last one is served, and an HTTP/1.0 answer declares
// no length of its own and keeps only a connection whose body is framed.
import * as http from "node:http";
import { connect } from "node:net";

let seen: string[] = [];
const MANY = 10000;
const held: Array<() => void> = [];
let answerAfterClose: () => void = () => {};
const srv = http.createServer((q, s) => {
  const url = q.url ?? "";
  if (url.startsWith("/n/")) {
    /* every seventh answers later than the ones behind it */
    const n = Number(url.slice(3));
    if (n % 7 === 0) { setTimeout(() => s.end("[" + n + "]"), 1 + (n % 3)); return; }
    s.end("[" + n + "]");
    return;
  }
  seen.push(url);
  s.on("close", () => { seen.push("close " + url); });
  if (url === "/slow") { setTimeout(() => { seen.push("answer slow"); s.end("re slow"); }, 60); return; }
  if (url === "/parts") { s.write("a"); setTimeout(() => { s.write("b"); s.end("c"); }, 30); return; }
  if (url === "/chunk") { s.write("a"); s.end("b"); return; }
  if (url === "/cl") { s.setHeader("Content-Length", 2); s.end("cl"); return; }
  if (url === "/empty") { s.end(); return; }
  if (url === "/204") { s.statusCode = 204; s.end(); return; }
  if (url === "/bye") s.setHeader("Connection", "close");
  if (url === "/ka") s.setHeader("Connection", "keep-alive");
  if (url === "/destroy") { s.destroy(); return; }
  if (url === "/wh") { s.writeHead(200, { "x-a": "1" }); s.end("wh"); return; }
  if (url === "/body") {
    let body = "";
    q.on("data", (d: Buffer) => { body += d.toString(); });
    q.on("end", () => { setTimeout(() => s.end("got " + body), 20); });
    return;
  }
  /* /after is answered only once the dropped socket has closed /kill: no race of the close against a timer */
  if (url === "/after") { answerAfterClose = () => { seen.push("answer after"); s.end("re after"); }; return; }
  if (url === "/kill") { s.on("close", () => { setTimeout(answerAfterClose, 10); }); setTimeout(() => q.socket.destroy(), 30); return; }
  if (url === "/never") { held.push(() => s.end("late")); return; }
  s.end("re " + url);
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const req = (path: string, version = "1.1", extra = "") => "GET " + path + " HTTP/" + version + "\r\nHost: x\r\n" + extra + "\r\n";
const CLOSE = "Connection: close\r\n";
const KEEP = "Connection: keep-alive\r\n";
const flat = (t: string) => t.split("\r\n").filter((l) => !l.startsWith("Date:")).join("|");

function talk(port: number, wire: string, wait: number): Promise<{ text: string; ended: boolean }> {
  return new Promise((done) => {
    let text = "";
    let ended = false;
    const c = connect(port, "127.0.0.1", () => { c.write(wire); });
    c.on("data", (d: Buffer) => { text += d.toString(); });
    c.on("end", () => { ended = true; });
    setTimeout(() => { c.destroy(); setTimeout(() => done({ text, ended }), 30); }, wait);
  });
}

async function one(port: number, label: string, wire: string): Promise<void> {
  seen = [];
  const r = await talk(port, wire, 300);
  console.log(label, "| ended", r.ended, "|", seen.join(","), "|", flat(r.text));
}

function many(port: number): Promise<void> {
  return new Promise((done) => {
    let wire = "";
    for (let i = 0; i < MANY; i++) wire += req("/n/" + i);
    wire += req("/n/" + MANY, "1.1", CLOSE);
    let text = "";
    const c = connect(port, "127.0.0.1", () => { c.write(wire); });
    c.on("data", (d: Buffer) => { text += d.toString(); });
    c.on("end", () => {
      /* every body is "[n]": read them off the wire in the order they came */
      let next = 0;
      let at = text.indexOf("[");
      let ordered = true;
      while (at >= 0) {
        const close = text.indexOf("]", at);
        if (Number(text.slice(at + 1, close)) !== next) ordered = false;
        next++;
        at = text.indexOf("[", close);
      }
      console.log("many", next, "in order", ordered);
      c.destroy();
      done();
    });
  });
}

async function main(port: number): Promise<void> {
  await one(port, "slow then fast", req("/slow") + req("/b"));
  await one(port, "parts then fast", req("/parts") + req("/b"));
  await one(port, "body then fast", "POST /body HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\n\r\nabc" + req("/b"));
  await one(port, "slow, closing, more", req("/slow") + req("/bye") + req("/c"));
  await one(port, "closing, more", req("/bye") + req("/c"));
  await one(port, "slow, destroyed, more", req("/slow") + req("/destroy") + req("/c"));
  await one(port, "destroyed, more", req("/destroy") + req("/c"));
  await one(port, "request says close, more", req("/a", "1.1", CLOSE) + req("/b"));
  await one(port, "slow request says close, more", req("/slow", "1.1", CLOSE) + req("/b"));
  await one(port, "slow request says close, junk", req("/slow", "1.1", CLOSE) + "x");
  await one(port, "request says close, blank lines", req("/slow", "1.1", CLOSE) + "\r\n\r\n");
  for (const p of ["/a", "/chunk", "/cl", "/empty", "/204", "/wh", "/ka", "/bye"]) await one(port, "1.0 " + p, req(p, "1.0"));
  for (const p of ["/a", "/chunk", "/cl", "/empty", "/204", "/wh", "/bye"])
    await one(port, "1.0 keep-alive " + p, req(p, "1.0", KEEP) + req("/b", "1.0"));
  await one(port, "1.0 then more", req("/a", "1.0") + req("/b", "1.0"));

  /* the client leaves in the middle of a pipeline */
  seen = [];
  const c = connect(port, "127.0.0.1", () => { c.write(req("/never") + req("/b") + req("/never") + req("/c")); });
  await sleep(100);
  c.destroy();
  await sleep(100);
  for (const answer of held) answer();
  await sleep(100);
  console.log("client left |", seen.filter((x) => !x.startsWith("close")).join(","));
  /* the server drops the socket in the middle of one */
  seen = [];
  await one(port, "server destroys", req("/never") + req("/b") + req("/destroy"));
  seen = [];
  await one(port, "server drops the socket", req("/kill") + req("/b") + req("/after") + req("/c"));
  await many(port);
}

srv.listen(0, "127.0.0.1", () => {
  const port = (srv.address() as { port: number }).port;
  main(port).then(() => {
    srv.close();
    console.log("done");
  });
});
