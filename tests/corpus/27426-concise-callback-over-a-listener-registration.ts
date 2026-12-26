// A concise arrow whose body is a registration with no value here, written into an overloaded `(res) => void` slot.
import http from "node:http";
import { EventEmitter } from "node:events";
class X { n = 0; inc(): this { this.n++; console.log("inc", this.n); return this; } }
function f(cb: (r: X) => void): void { cb(new X()); }
f((r) => r.inc());
const s = http.createServer((_q, res) => res.end("ok"));
s.listen(0, () => {
  const port = (s.address() as { port: number }).port;
  http.get(`http://127.0.0.1:${port}/`, (res) => res.on("data", (d: Buffer) => { console.log(d.toString()); s.close(); }));
});
