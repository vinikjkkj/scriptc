import * as http from "node:http";
import { connect } from "node:net";

let seen: string[] = [];
let t0 = 0;
const at: string[] = [];
const mark = (what: string) => { seen.push(what); at.push(what + "@" + (Date.now() - t0)); };
const srv = http.createServer((q, s) => {
  const url = q.url ?? "";
  if (t0 === 0) t0 = Date.now();
  seen.push(url);
  s.on("close", () => { mark("close " + url); });
  if (url === "/slow") { setTimeout(() => { mark("answer slow"); s.end("re slow"); }, 60); return; }
  if (url === "/kill") { setTimeout(() => { at.push("destroy@" + (Date.now() - t0)); q.socket.destroy(); }, 30); return; }
  if (url === "/c") { const w = Date.now(); while (Date.now() - w < 80) {} }
  s.end("re " + url);
});
const req = (path: string) => "GET " + path + " HTTP/1.1\r\nHost: x\r\n\r\n";

srv.listen(0, "127.0.0.1", () => {
  const port = (srv.address() as { port: number }).port;
  const c = connect(port, "127.0.0.1", () => { c.write(req("/kill") + req("/b") + req("/slow") + req("/c")); });
  c.on("data", () => {});
  setTimeout(() => {
    c.destroy();
    console.log("ORDER " + seen.join(",") + " | " + at.join(" "));
    srv.close();
  }, 300);
});
