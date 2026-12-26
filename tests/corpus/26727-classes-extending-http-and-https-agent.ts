// A class extending http.Agent / https.Agent carries its own requests; instanceof and getName agree with the
// runtime's own agents. Socket reuse is not part of this row.
import * as http from "node:http";
import * as https from "node:https";
import { readFileSync } from "node:fs";

class Mine extends http.Agent {
  made = 0;
  createConnection(options: any, cb?: any): any {
    this.made++;
    return super.createConnection(options, cb);
  }
}
class Secure extends https.Agent {}

const native = new http.Agent({ maxSockets: 7 });
const mine = new Mine({ keepAlive: true, maxSockets: 1 });
const secure = new Secure({ keepAlive: true });
console.log("instanceof", mine instanceof http.Agent, mine instanceof Mine, secure instanceof https.Agent, secure instanceof http.Agent);
console.log("instanceof native", native instanceof http.Agent);
const held: unknown[] = [mine, native, secure, {}, 1];
for (const v of held) console.log("kind", v instanceof http.Agent, v instanceof https.Agent);
console.log("fields", mine.keepAlive, mine.maxSockets, mine.maxFreeSockets, mine.protocol, mine.defaultPort, secure.protocol, secure.defaultPort, secure.keepAlive);
console.log("names", mine.getName({ host: "h", port: 1 }), native.getName({ host: "h", port: 1 }));

function get(port: number, agent: http.Agent, path: string, done: () => void): void {
  http.get({ port, host: "127.0.0.1", path, agent }, (res) => {
    let body = "";
    res.on("data", (d) => (body += String(d)));
    res.on("end", () => {
      console.log(path, res.statusCode, body);
      done();
    });
  });
}

const sockets = new Set<unknown>();
const server = http.createServer((q, r) => {
  sockets.add(q.socket);
  r.end("hello " + q.url);
});
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  let left = 2;
  const after = (): void => {
    if (--left !== 0) return;
    get(port, mine, "/c", () => {
      console.log("made", mine.made > 0, sockets.size > 0);
      const free = Object.values(mine.freeSockets);
      console.log("free lists", free.length, Object.keys(mine.sockets).length);
      mine.destroy();
      secureLeg();
    });
  };
  get(port, mine, "/a", after);
  get(port, mine, "/b", after);
  console.log("queued", Object.keys(mine.requests).length);
});

function secureLeg(): void {
  server.close();
  const dir = "tests/fixtures/server/certs/";
  const s = https.createServer(
    { cert: readFileSync(dir + "localhost.pem", "utf8"), key: readFileSync(dir + "localhost-key.pem", "utf8") },
    (q, r) => r.end("secure " + q.url),
  );
  s.listen(0, "127.0.0.1", () => {
    const port = (s.address() as { port: number }).port;
    const ca = readFileSync(dir + "ca.pem", "utf8");
    const one = (path: string, done: () => void): void => {
      const req = https.get({ port, host: "127.0.0.1", path, ca, agent: secure }, (res) => {
        let body = "";
        res.on("data", (d) => (body += String(d)));
        res.on("end", () => {
          console.log(path, res.statusCode, body);
          done();
        });
      });
      req.on("error", (e: any) => console.log("error", e.message));
    };
    one("/s1", () =>
      setImmediate(() =>
        one("/s2", () => {
          secure.destroy();
          s.close();
          console.log("end");
        }),
      ),
    );
  });
}
