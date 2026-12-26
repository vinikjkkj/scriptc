// The server closes a kept connection while the program has nothing open but a timer: the next request dials afresh.
import http from "node:http";
import type { Socket } from "node:net";

let connections = 0;
const seen: Socket[] = [];
const server = http.createServer((req, res) => {
  seen.push(req.socket);
  res.end("ok");
});
server.on("connection", (s) => {
  connections++;
  s.unref();
});
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  server.unref();
  const get = (label: string): Promise<void> =>
    new Promise((done) => {
      const req = http.get({ host: "127.0.0.1", port, path: "/" }, (res) => {
        res.resume();
        res.on("end", () => {
          console.log(label, connections, req.reusedSocket);
          done();
        });
      });
      req.on("error", (e: Error) => {
        console.log(label, "error", e.message, req.reusedSocket);
        done();
      });
    });
  const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
  const run = async (): Promise<void> => {
    await get("first");
    seen[seen.length - 1]!.destroy();
    await wait(200);
    await get("closed-while-only-a-timer-ran");
    seen[seen.length - 1]!.end();
    await wait(200);
    await get("ended-while-only-a-timer-ran");
    console.log("done", connections);
  };
  void run();
});
