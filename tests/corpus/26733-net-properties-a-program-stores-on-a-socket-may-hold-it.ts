// A socket's own properties may reference the socket (`socket._httpMessage = req`): they stay readable after 'close', and the
// cycle they close is collected (the leak audit runs over this program).
import * as net from "node:net";
import * as tls from "node:tls";
import * as fs from "node:fs";
import * as path from "node:path";

const kOwner = Symbol("owner");

function tie(label: string, socket: unknown): void {
  const s = socket as any;
  s.label = label;
  const message: { socket: unknown; label: string } = { socket, label };
  s._httpMessage = message;
  const owner: { back: unknown; label: string } = { back: socket, label };
  s[kOwner] = owner;
  const list: unknown[] = [socket];
  s.list = list;
}

function read(when: string, socket: unknown): string {
  const s = socket as any;
  return when + " " + s.label + " " + (s._httpMessage.socket === s) + " " + s[kOwner].label + " " + (s[kOwner].back === s) + " " + s.list.length;
}

const seen: string[] = [];

function watch(label: string, s: net.Socket, done: () => void): void {
  tie(label, s);
  s.on("error", () => {});
  s.on("close", () => {
    seen.push(read("in-close", s));
    setTimeout(() => {
      seen.push(read("after", s));
      done();
    }, 10);
  });
}

function round(secure: boolean, next: () => void): void {
  const kind = secure ? "tls" : "net";
  let left = 2;
  let srvClose = (): void => {};
  const done = (): void => {
    if (--left === 0) {
      seen.sort();
      console.log(seen.join("\n"));
      seen.length = 0;
      srvClose();
      next();
    }
  };
  const onconn = (s: net.Socket): void => {
    watch(kind + "-accepted", s, done);
    s.on("data", () => {});
    s.on("end", () => s.end());
  };
  const dir = path.join(process.cwd(), "tests", "fixtures", "server", "certs");
  const srv = secure
    ? tls.createServer({ cert: fs.readFileSync(path.join(dir, "localhost.pem"), "utf8"), key: fs.readFileSync(path.join(dir, "localhost-key.pem"), "utf8") }, onconn)
    : net.createServer(onconn);
  srvClose = (): void => { srv.close(); };
  srv.listen(0, "127.0.0.1", () => {
    const port = (srv.address() as { port: number }).port;
    const c = secure
      ? tls.connect({ port, host: "127.0.0.1", rejectUnauthorized: false }, () => { c.end("x"); })
      : net.connect(port, "127.0.0.1", () => { c.end("x"); });
    watch(kind + "-client", c, done);
    c.on("data", () => {});
  });
}

/* a socket nobody connected: only its properties hold it */
function idle(): void {
  const s = new net.Socket();
  tie("never-connected", s);
  console.log(read("idle", s));
}

idle();
round(false, () => round(true, () => console.log("done")));
