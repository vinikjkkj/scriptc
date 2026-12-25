// Arrays of net.Socket and http.ClientRequest: the buckets a connection pool keeps.
import { createServer, connect, Socket } from "node:net";
import { createServer as createHttpServer, request, ClientRequest } from "node:http";

const pool = new Map<string, Socket[]>();

function bucket(name: string): Socket[] {
  const existing = pool.get(name);
  if (existing !== undefined) return existing;
  const fresh: Socket[] = [];
  pool.set(name, fresh);
  return fresh;
}

const server = createServer((socket) => socket.end("bye"));
server.listen(0, () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const first = connect(port, "127.0.0.1");
  const second = connect(port, "127.0.0.1");
  const list = bucket("a");
  list.push(first);
  list.push(second);
  console.log(bucket("a").length, list.indexOf(second), list.includes(first), list[0] === first, list[1] === first);
  const removed = list.splice(list.indexOf(first), 1);
  console.log(removed.length, removed[0] === first, list.length, list[0] === second);
  const sockets: Record<string, Socket[]> = {};
  if (!sockets["h:80:"]) sockets["h:80:"] = [];
  sockets["h:80:"].push(first);
  console.log(Object.keys(sockets).join(), sockets["h:80:"].length, sockets["h:80:"][0] === first);
  delete sockets["h:80:"];
  console.log(Object.keys(sockets).length);
  let ended = 0;
  for (const socket of [first, second]) {
    socket.on("data", () => {});
    socket.on("close", () => {
      ended++;
      if (ended === 2) {
        server.close();
        requests();
      }
    });
  }
  list.pop();
  console.log(list.length, pool.size);
});

function requests(): void {
  const origin = createHttpServer((_req, res) => res.end("ok"));
  origin.listen(0, () => {
    const address = origin.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const queued: ClientRequest[] = [];
    let answered = 0;
    for (let i = 0; i < 2; i++) {
      const req = request({ host: "127.0.0.1", port, path: "/" + i }, (res) => {
        res.on("data", () => {});
        res.on("end", () => {
          answered++;
          if (answered === 2) {
            console.log("answered", answered, queued.length);
            origin.close();
          }
        });
      });
      queued.push(req);
    }
    console.log(queued.indexOf(queued[1]!), queued.length);
    const req0 = queued.shift()!;
    console.log(req0 !== queued[0], queued.length);
    queued[0]!.end();
    req0.end();
  });
}
