// A keep-alive agent never reuses a connection the server has closed, and keeps one across a destroy() made before
// the socket was assigned or once the response has ended: outcomes and connection counts as on Node.
// Nine requests per agent: from the eleventh, Node warns about the error listeners its own agent piles on the socket.
import http from "node:http";

let connections = 0;
const server = http.createServer((req, res) => {
  if (req.url === "/close") res.setHeader("connection", "close");
  res.end("page");
  if (req.url === "/fin") {
    setImmediate(() => {
      req.socket.end();
    });
  }
});
server.on("connection", () => {
  connections++;
});

const once = (port: number, agent: http.Agent, path: string, when: string, seen: string[]): Promise<void> =>
  new Promise((done) => {
    const req = http.get({ host: "127.0.0.1", port, path, agent }, (res) => {
      res.on("data", () => {});
      res.on("end", () => {
        seen.push("end");
        if (when === "end") req.destroy();
      });
    });
    req.on("socket", () => {
      if (when === "socket") req.destroy();
    });
    req.on("error", (e: NodeJS.ErrnoException) => {
      seen.push(`error ${String(e.code)}`);
    });
    /* /fin: the server closes after the answer. The next request waits until this side has seen it, so that whether
       the connection is reused does not depend on how late the FIN is read. */
    let waiting = path === "/fin" && when === "" ? 2 : 1;
    const arrived = (): void => {
      if (--waiting === 0) setTimeout(done, 5);
    };
    if (waiting === 2) req.on("socket", (socket) => socket.once("close", arrived));
    req.on("close", arrived);
    if (when === "sync") req.destroy();
  });

async function run(port: number): Promise<void> {
  for (const [path, when] of [["/", ""], ["/fin", ""], ["/close", ""], ["/", "sync"], ["/", "socket"], ["/", "end"]]) {
    const agent = new http.Agent({ keepAlive: true });
    const seen: string[] = [];
    const before = connections;
    for (let i = 0; i < 9; i++) await once(port, agent, String(path), String(when), seen);
    const count = (k: string): number => seen.filter((s) => s === k).length;
    console.log(String(path), String(when), "end", count("end"), "errors", seen.length - count("end"), "connections", connections - before);
    agent.destroy();
  }
  server.close();
}

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  void run(typeof address === "object" && address !== null ? address.port : 0);
});
