// A connection that is kept is freed after the request's 'close', on the tick its response's 'end' is followed by: a request
// made inside 'end' or 'close' dials, one made from a promise 'end' resolved reuses. The global agent, a keepAlive agent,
// a subclass that dials itself (a proxy agent's shape) and an agent that does not keep.
import http from "node:http";
import net from "node:net";

// a proxy agent's shape: an Agent subclass that opens the connection itself
class Tunnel extends http.Agent {
  createConnection(options: any): net.Socket {
    return net.connect(Number(options.port), "127.0.0.1");
  }
}

const cases = ["in-end", "in-close", "in-then", "in-tick"];

function exchange(label: string, where: string, agent: http.Agent | null): Promise<void> {
  return new Promise<void>((finished) => {
    let connections = 0;
    // a server of its own, so no socket left by another case can serve this one
    const server = http.createServer((_req, res) => res.end("ok"));
    server.on("connection", () => connections++);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      const make = (): http.ClientRequest =>
        agent === null ? http.get({ host: "127.0.0.1", port, path: "/" }) : http.get({ host: "127.0.0.1", port, path: "/", agent });
      const after: Promise<void>[] = [];
      const next = (): Promise<void> =>
        new Promise((done) => {
          const second = make();
          second.on("response", (res) => {
            res.resume();
            res.on("end", () => {
              console.log(label, where, "next reused", second.reusedSocket, "connections", connections);
              done();
            });
          });
        });
      const req = make();
      req.on("close", () => {
        console.log(label, where, "close");
        if (where === "in-close") after.push(next());
      });
      req.on("response", (res) => {
        res.resume();
        const ended = new Promise<void>((resolve) => {
          res.on("end", () => {
            console.log(label, where, "end");
            if (where === "in-end") after.push(next());
            process.nextTick(() => {
              console.log(label, where, "tick");
              if (where === "in-tick") after.push(next());
            });
            resolve();
          });
        });
        void ended.then(() => {
          console.log(label, where, "then");
          if (where === "in-then") after.push(next());
          setTimeout(
            () =>
              void Promise.all(after).then(() => {
                server.close();
                finished();
              }),
            50,
          );
        });
      });
    });
  });
}

const run = async (): Promise<void> => {
  for (const where of cases) await exchange("default", where, null);
  for (const where of cases) await exchange("keepalive", where, new http.Agent({ keepAlive: true }));
  for (const where of cases) await exchange("subclass", where, new Tunnel({ keepAlive: true }));
  for (const where of cases) await exchange("plain-agent", where, new http.Agent({}));
  console.log("done");
  process.exit(0);
};
void run();
