// new net.Socket(options), socket.readable = v and socket.push() feed listeners as Node's Duplex does.
import * as net from "node:net";
const s = new net.Socket({ writable: false });
const x0 = s as any;
console.log(s.writable, s.readable, s.destroyed, x0.writableEnded, x0.writableFinished);
(s as any).readable = true;
s.on("error", (e: NodeJS.ErrnoException) => console.log("error", e.code, e.message));
s.on("close", () => console.log("close"));
s.on("data", (d: Buffer) => console.log("data", String(d)));
s.on("end", () => console.log("end", s.writable, s.destroyed));
const x = s as any;
console.log(x.push("zz"), x.push(Buffer.from("yy")));
x.push(null);
console.log("pushed", s.readable);
const t = new net.Socket({ readable: false });
console.log("t", t.readable, t.writable);
const u = new net.Socket({ allowHalfOpen: true, noDelay: true });
console.log("u", u.readable, u.writable, (u as any).allowHalfOpen, (s as any).allowHalfOpen);
const server = net.createServer((c: net.Socket) => { c.end("hi"); c.on("data", (d: Buffer) => { console.log("server got", String(d)); server.close(); }); });
setTimeout(() => {
  console.log("later", s.destroyed, s.writable, s.readable);
  server.listen(0, "127.0.0.1", () => {
    const h = new net.Socket({ allowHalfOpen: true });
    h.on("data", (d: Buffer) => console.log("client", String(d)));
    h.on("end", () => { console.log("client end", h.writable); h.end("bye"); });
    h.connect((server.address() as { port: number }).port, "127.0.0.1");
  });
}, 100);
