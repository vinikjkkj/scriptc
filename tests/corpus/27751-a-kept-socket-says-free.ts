// socket.on('free') / once('free'): a kept connection says so after the request's 'close', on the default requests, a
// keepAlive agent and a subclass that dials itself.
import http from "node:http";
import net from "node:net";

class Tunnel extends http.Agent {
  createConnection(options: any): net.Socket {
    return net.connect(Number(options.port), "127.0.0.1");
  }
}

const server = http.createServer((_req, res) => res.end("ok"));
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const run = async (label: string, agent: http.Agent | null): Promise<void> => {
    for (let n = 0; n < 2; n++) {
      const req =
        agent === null ? http.get({ host: "127.0.0.1", port, path: "/" }) : http.get({ host: "127.0.0.1", port, path: "/", agent });
      req.on("socket", (socket) => {
        socket.once("free", () => console.log(label, n, "once free"));
        if (n === 0) socket.on("free", () => console.log(label, "on free"));
      });
      req.on("close", () => console.log(label, n, "close"));
      await new Promise<void>((done) => {
        req.on("response", (res) => {
          res.resume();
          res.on("end", () => {
            console.log(label, n, "end", req.reusedSocket);
            setTimeout(done, 20);
          });
        });
      });
    }
  };
  const all = async (): Promise<void> => {
    await run("default", null);
    await run("keepalive", new http.Agent({ keepAlive: true }));
    await run("tunnel", new Tunnel({ keepAlive: true }));
    process.exit(0);
  };
  void all();
});
