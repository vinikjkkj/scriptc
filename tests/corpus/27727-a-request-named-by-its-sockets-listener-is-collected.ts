import http from "node:http";
import net from "node:net";

// Each request leaves a ring behind: a listener on its socket names the request. The collector takes finished ones while
// later requests run, so each round also reads the request before it.
const rounds = 120;
let done = 0;
let seen = 0;
let previous: http.ClientRequest | undefined;

const server = http.createServer((q, r) => r.end(`ok ${String(q.url)}`));
const agent = new http.Agent({ keepAlive: false, maxSockets: 4 });

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const next = (): void => {
    const options: any = { host: "127.0.0.1", port, path: `/r${String(done)}`, agent };
    const req = http.get(options, (res: any) => {
      let body = "";
      res.on("data", (d: Buffer) => {
        body += d.toString();
      });
      res.on("end", () => {
        if (body === `ok /r${String(done)}`) done++;
        if (previous !== undefined && previous.destroyed) seen++;
        previous = req;
        if (done < rounds) setTimeout(next, 0);
        else {
          console.log("answered", done, "seen", seen);
          server.close(() => console.log("server closed"));
        }
      });
    });
    req.on("socket", (socket: net.Socket) => {
      socket.once("error", () => {
        req.destroy();
        socket.destroy();
      });
    });
  };
  next();
});
