// http.request with an agent that is the program's own object: Node builds the
// request without a socket, calls agent.addRequest(req, options) and waits for
// req.onSocket(socket).
import http from "node:http";
import net from "node:net";

class DirectAgent {
  served = 0;
  delayMs: number;
  constructor(delayMs: number) {
    this.delayMs = delayMs;
  }
  addRequest(req: http.ClientRequest, options: any): void {
    this.served++;
    console.log("addRequest", this.served, options.method, options.path, req.destroyed);
    if (this.delayMs === 0) {
      req.onSocket(net.connect(options.port, "127.0.0.1"));
    } else {
      const port: number = options.port;
      setTimeout(() => req.onSocket(net.connect(port, "127.0.0.1")), this.delayMs);
    }
  }
}

class Wrong {
  protocol = "https:";
  addRequest(req: http.ClientRequest): void {
    console.log("not reached", req.destroyed);
  }
}

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const host = String(req.headers.host).replace(/:\d+$/, ":PORT");
    res.end(`${req.method} ${req.url} host=${host} connection=${req.headers.connection} x=${req.headers["x-mark"]} body=${body}`);
  });
});

function once(port: number, agent: DirectAgent, path: string, chunks: string[]): Promise<void> {
  return new Promise((resolve) => {
    const req = http.request(
      { host: "127.0.0.1", port, path, method: chunks.length ? "POST" : "GET", headers: { "x-mark": "m" }, agent: agent as unknown as http.Agent },
      (res) => {
        let text = "";
        res.on("data", (d) => (text += d));
        res.on("end", () => {
          console.log(res.statusCode, text);
          resolve();
        });
      },
    );
    req.on("socket", (socket) => console.log("socket", path, socket.destroyed));
    console.log("made", path);
    for (let i = 0; i + 1 < chunks.length; i++) req.write(chunks[i]!);
    req.end(chunks[chunks.length - 1] ?? "");
    console.log("ended", path);
  });
}

server.listen(0, async () => {
  const port = server.address().port;
  const now = new DirectAgent(0);
  const later = new DirectAgent(20);
  await once(port, now, "/now", []);
  await once(port, later, "/later", ["one", "two", "three"]);
  await once(port, later, "/whole", ["all of it"]);
  console.log("served", now.served, later.served);
  try {
    http.request({ host: "127.0.0.1", port, agent: new Wrong() as unknown as http.Agent });
  } catch (e) {
    console.log((e as NodeJS.ErrnoException).code, (e as Error).message);
  }
  server.close();
});
