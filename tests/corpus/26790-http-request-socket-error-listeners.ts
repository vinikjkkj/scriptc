// The 'error' listeners a program puts on a socket http holds hear the socket's error too, after the request's.
import * as net from "node:net";
import * as http from "node:http";

const server = net.createServer((c) => {
  c.on("error", () => {});
  c.on("data", () => {});
});

function destroyed(port: number): Promise<void> {
  return new Promise<void>((done) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/" });
    const failed = new Promise<void>((_, reject) => req.on("error", reject));
    failed.catch((e) => console.log("request rejected", (e as Error).message));
    req.on("close", () => console.log("request close"));
    req.on("socket", (s) => {
      s.on("error", (e: Error) => console.log("socket error", e.message));
      s.on("close", () => {
        console.log("socket close");
        done();
      });
      s.on("connect", () => {
        s.destroy(new Error("boom"));
        process.nextTick(() => console.log("tick"));
        Promise.resolve().then(() => console.log("microtask"));
      });
    });
    req.end();
  });
}

// the server's side of the same: a listener on the connection a request arrived on
const app = http.createServer((q, s) => {
  q.socket.on("error", (e: Error) => console.log("server socket error", e.message));
  q.socket.on("close", () => {
    console.log("server socket close");
    app.close();
  });
  q.socket.destroy(new Error("handler gave up"));
});

server.listen(0, "127.0.0.1", async () => {
  await destroyed((server.address() as { port: number }).port);
  server.close();
  app.listen(0, "127.0.0.1", () => {
    const req = http.request({ host: "127.0.0.1", port: (app.address() as { port: number }).port });
    req.on("error", (e) => console.log("request failed", (e as NodeJS.ErrnoException).code));
    req.end();
  });
});
