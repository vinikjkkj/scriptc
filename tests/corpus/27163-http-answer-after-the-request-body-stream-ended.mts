/* eslint-disable @typescript-eslint/no-explicit-any */
import http from "node:http";
import { Readable } from "node:stream";
const server = http.createServer((req, res) => {
  const s: Readable = req;
  let n = 0;
  s.on("data", (d: Buffer) => { n += d.length; });
  s.on("end", () => { console.log("server end", n); setTimeout(() => res.end("ok " + String(n)), 20); });
  s.on("error", (e) => console.log("server err", e.message));
  s.on("close", () => console.log("server close"));
});
server.listen(0, () => {
  const port = (server.address() as any).port;
  const r = http.request({ port, path: "/", method: "POST" }, (res) => { res.on("data", (d) => console.log(d.toString())); res.on("end", () => server.close()); });
  r.on("error", (e) => console.log("client err", e.message));
  r.end("hello");
});
