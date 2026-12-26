// Requests with no `agent` share one connection, as through Node's global agent: agent:false and a Connection: close
// header do not, a connection the server destroyed fails the next request with ECONNRESET and reusedSocket, and one
// closed while the program was busy elsewhere is replaced. Every line prints the server's connection count.
import http from "node:http";
import type { Socket } from "node:net";

let connections = 0;
let last: Socket | null = null;
const server = http.createServer((req, res) => {
  last = req.socket;
  if (req.method === "POST") {
    let body = "";
    req.on("data", (d: Buffer) => (body += String(d)));
    req.on("end", () => res.end("got " + body));
    return;
  }
  if (req.url === "/slow") {
    setTimeout(() => res.end("late"), 5300);
    return;
  }
  res.end("ok " + String(req.headers.connection));
});
server.on("connection", () => connections++);
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const send = (label: string, req: http.ClientRequest, done: () => void): void => {
    req.on("error", (e: Error) => {
      console.log(label, "error", e.message, (e as { readonly code?: string }).code, req.reusedSocket);
      done();
    });
    req.on("response", (res) => {
      let body = "";
      res.on("data", (d: Buffer) => (body += String(d)));
      res.on("end", () => {
        console.log(label, body, connections, req.reusedSocket);
        done();
      });
    });
  };
  const get = (label: string): Promise<void> =>
    new Promise((done) => send(label, http.get({ host: "127.0.0.1", port, path: "/" }), done));
  const once = (label: string): Promise<void> =>
    new Promise((done) => send(label, http.get({ host: "127.0.0.1", port, path: "/", agent: false }), done));
  const post = (label: string): Promise<void> =>
    new Promise((done) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/", method: "POST" });
      send(label, req, done);
      req.write("one ");
      req.end("two");
    });
  const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
  const run = async (): Promise<void> => {
    await get("first");
    await get("second");
    await post("post");
    await post("post-again");
    await once("agent-false");
    await get("after-false");
    await new Promise<void>((done) => send("asks-close", http.get({ host: "127.0.0.1", port, path: "/", headers: { connection: "close" } }), done));
    await get("after-asks");
    await get("before-destroy");
    last!.destroy();
    await get("server-destroyed-at-once");
    await get("fresh");
    last!.destroy();
    await wait(100);
    await get("server-destroyed-a-while-ago");
    last!.end();
    await wait(100);
    await get("server-ended-a-while-ago");
    await new Promise<void>((done) => {
      const req = http.get({ host: "127.0.0.1", port, path: "/" }, (res) => res.resume());
      req.on("socket", (s) => console.log("socket event", s.destroyed));
      req.on("timeout", () => console.log("timeout on a quick request"));
      req.on("close", () => done());
    });
    await get("unread-after");
    await new Promise<void>((done) => {
      const req = http.get({ host: "127.0.0.1", port, path: "/slow" });
      req.on("timeout", () => console.log("timeout after the agent's five seconds"));
      send("slow", req, done);
    });
    console.log("done", connections);
    server.close(() => console.log("closed"));
  };
  void run();
});
