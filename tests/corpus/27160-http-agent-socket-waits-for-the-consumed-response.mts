// keep-alive agent: the socket goes back only once the response is consumed
import http from "node:http";
let conns = 0;
const server = http.createServer((q, s) => { s.end("answer " + q.url); });
server.on("connection", () => { conns++; });
server.listen(0, () => {
  const port = (server.address() as any).port;
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const get = (path: string): Promise<http.IncomingMessage> =>
    new Promise((resolve) => { http.get({ port, path, agent }, resolve); });
  const read = (res: http.IncomingMessage): Promise<string> =>
    new Promise((resolve) => {
      let out = "";
      res.on("data", (d: Buffer) => { out += d.toString(); });
      res.on("end", () => resolve(out));
    });
  (async () => {
    const a = await get("/a");
    let second = false;
    const b = get("/b").then((r) => { second = true; return r; });
    await new Promise<void>((r) => setTimeout(r, 30));
    console.log("second before consume", second, "connections", conns);
    console.log(await read(a));
    console.log(await read(await b), "connections", conns);
    const c = await get("/c");
    await new Promise<void>((r) => setTimeout(r, 10));
    c.destroy();
    console.log(await read(await get("/d")), "connections", conns);
    agent.destroy();
    server.close();
  })();
});
